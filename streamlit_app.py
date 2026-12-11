"""Andon Call & Eskalasi - demo Streamlit mandiri.

Versi Python dari dashboard Andon (mock API + public/dashboard.html).
Tidak memakai n8n, Telegram, atau API Node: semua data demo hidup di
session_state dan di-reset saat app dimulai ulang. Cocok untuk deploy
ke Streamlit Community Cloud.
"""

from __future__ import annotations

import csv
import html
import io
import random
import re
import uuid
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone

import altair as alt
import pandas as pd
import streamlit as st

try:
    from zoneinfo import ZoneInfo

    TZ = ZoneInfo("Asia/Jakarta")
except Exception:  # Windows tanpa tzdata
    TZ = timezone(timedelta(hours=7))

# ---------------------------------------------------------------------------
# Konfigurasi domain (sama dengan mock-andon-api.js)
# ---------------------------------------------------------------------------

LINES = {
    "Assembly Line 2": {
        "stations": ["Torque Station 5", "Part Supply", "Final Inspection"],
        "problems": [
            "Nutrunner torque NG",
            "Material habis di line",
            "Part cacat dari supplier",
        ],
    },
    "Welding Line 1": {
        "stations": ["Spot Weld Robot 1", "Spot Weld Robot 3", "Jig Station"],
        "problems": [
            "Robot alarm - electrode tip aus",
            "Hasil las tidak standar",
            "Jig longgar",
        ],
    },
    "Press Line 3": {
        "stations": ["Stamping 400T", "Blanking 200T"],
        "problems": [
            "Die macet / misfeed",
            "Burry pada part",
            "Sensor safety trip",
        ],
    },
    "Paint Line 1": {
        "stations": ["Booth 1", "Booth 2", "Oven"],
        "problems": [
            "Cacat cat / bintik debu",
            "Tekanan udara drop",
            "Suhu oven tidak stabil",
        ],
    },
}
DEFAULT_LINES = list(LINES)
CYCLE_SEC = {
    "Assembly Line 2": 60,
    "Welding Line 1": 45,
    "Press Line 3": 12,
    "Paint Line 1": 90,
}
PIC = {
    "Machine": "Maintenance",
    "Material": "PPIC / Gudang",
    "Method": "Engineering / QC",
    "Man": "Team Leader",
}

RULES = [
    ("Material", re.compile(r"material|supplier|habis|stok|telat|kurang part|part (belum|kurang|kosong)|komponen", re.I)),
    ("Man", re.compile(r"operator (tidak|tdk|sakit|izin|baru|belum|kurang|telat|terlambat|salah)|(kurang|tidak ada) (orang|operator)|absen|tidak hadir|salah (pasang|ambil|input)|human|training", re.I)),
    ("Method", re.compile(r"setting|parameter|sop|prosedur|debu|kotor|kebersihan|burry|tidak standar|kualitas|cacat cat", re.I)),
    ("Machine", re.compile(r"robot|alarm|mesin|die|sensor|torque|nutrunner|electrode|tip|kompresor|udara|listrik|oven|suhu|jig|tool|macet|misfeed|trip|error|bocor|rusak", re.I)),
]
DANGER = re.compile(
    r"kondisi bahaya|\bapi\b|kebakaran|terbakar|asap|ledak|cedera|luka|kecelakaan|"
    r"terjepit|tertimpa|jatuh dari|pingsan|tersengat|kesetrum|setrum|berdarah|"
    r"terpeleset|terbentur|terpotong|korsleting|percikan|bocor gas|gas bocor|bau gas|"
    r"kimia|tumpahan|\bb3\b|oli tumpah",
    re.I,
)

ESC_L2_MIN = 1
ESC_L3_MIN = 2
OEE_TARGET = 0.85
STATUS_LABEL = {"open": "OPEN", "ack": "DITANGANI", "closed": "CLOSED"}
LEVEL_LABEL = {"ack": "🔧 DITANGANI", "l1": "🟡 L1", "l2": "🟠 L2", "l3": "🔴 L3"}
LEVEL_RANK = {"ack": 0, "l1": 1, "l2": 2, "l3": 3}
BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]


def classify(problem: str) -> str:
    for name, rx in RULES:
        if rx.search(problem or ""):
            return name
    return "Machine"


def is_danger(problem: str) -> bool:
    return bool(DANGER.search(problem or ""))


# ---------------------------------------------------------------------------
# Helper waktu
# ---------------------------------------------------------------------------

def now_dt() -> datetime:
    return datetime.now(TZ)


def minutes_between(a: datetime, b: datetime) -> float:
    return (b - a).total_seconds() / 60.0


def fmt_dur(minutes: float) -> str:
    total = max(0, int(round(minutes * 60)))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def fmt_time(dt: datetime) -> str:
    return f"{dt.day:02d} {BULAN[dt.month - 1]} {dt.hour:02d}:{dt.minute:02d}"


def fmt_day(dt: datetime) -> str:
    return f"{dt.day:02d} {BULAN[dt.month - 1]}"


def resp_min(andon: dict) -> float | None:
    if andon.get("ackAt"):
        return minutes_between(andon["createdAt"], andon["ackAt"])
    return None


def duration_min(andon: dict, now: datetime) -> float:
    return minutes_between(andon["createdAt"], andon.get("closedAt") or now)


def level_of(andon: dict, now: datetime) -> str:
    if andon["status"] == "ack":
        return "ack"
    if andon["danger"]:
        return "l3"
    m = minutes_between(andon["createdAt"], now)
    esc = andon.get("escMin") or {"l2": ESC_L2_MIN, "l3": ESC_L3_MIN}
    if m >= esc["l3"]:
        return "l3"
    if m >= esc["l2"]:
        return "l2"
    return "l1"


def level_badge(level: str) -> str:
    return LEVEL_LABEL.get(level, level.upper())


def r1(x: float | None) -> str:
    return "–" if x is None else f"{x:.1f}"


def p100(x: float | None) -> str:
    return "–" if x is None else f"{x * 100:.1f}%"


def oee_status(x: float | None) -> str:
    if x is None:
        return "–"
    if x >= OEE_TARGET:
        return "● Sesuai target"
    if x >= 0.6:
        return "▲ Perlu perbaikan"
    return "■ Rendah"


# ---------------------------------------------------------------------------
# Data demo
# ---------------------------------------------------------------------------

BASE_SEED = [
    # line, station, problem, operator, menit_lalu, durasi (None = belum tutup), by, note, ack, ack_by
    ("Welding Line 1", "Spot Weld Robot 3", "Robot alarm - electrode tip aus", "Siti", 430, 18, "Leader Andi", "Ganti electrode tip", None, None),
    ("Assembly Line 2", "Torque Station 5", "Nutrunner torque NG", "Budi", 395, 9, "Leader Rudi", "Ganti socket nutrunner", None, None),
    ("Press Line 3", "Stamping 400T", "Die macet / misfeed", "Andi", 340, 27, "Leader Dedi", "Die dibersihkan, feeder disetel ulang", None, None),
    ("Welding Line 1", "Spot Weld Robot 1", "Robot alarm - electrode tip aus", "Siti", 290, 15, "Leader Andi", "Ganti electrode tip, cek jadwal dressing", None, None),
    ("Paint Line 1", "Booth 2", "Tekanan udara drop", "Rina", 250, 6, "Leader Wati", "Reset kompresor", None, None),
    ("Assembly Line 2", "Part Supply", "Material habis di line", "Joko", 205, 12, "Leader Rudi", "Forklift kirim part dari gudang", None, None),
    ("Welding Line 1", "Spot Weld Robot 3", "Robot alarm - electrode tip aus", "Siti", 150, 21, "Leader Andi", "Tip aus lagi, eskalasi ke maintenance", None, None),
    ("Press Line 3", "Stamping 400T", "Die macet / misfeed", "Andi", 95, 11, "Leader Dedi", "Sensor feeder dibersihkan", None, None),
    ("Assembly Line 2", "Torque Station 5", "Nutrunner torque NG", "Budi", 40, None, None, None, 3, "Leader Rudi"),
    ("Paint Line 1", "Booth 1", "Cacat cat / bintik debu", "Rina", 12, None, None, None, None, None),
]


def _mk_andon(seq: int, line: str, station: str, problem: str, operator: str,
              created: datetime, danger: bool = False) -> dict:
    category = classify(problem)
    return {
        "id": f"ANDON-{seq:04d}",
        "line": line,
        "station": station,
        "problem": problem,
        "operator": operator,
        "category": category,
        "pic": PIC[category],
        "danger": bool(danger or is_danger(problem)),
        "escMin": {"l2": ESC_L2_MIN, "l3": ESC_L3_MIN},
        "status": "open",
        "createdAt": created,
        "ackAt": None,
        "ackBy": None,
        "closedAt": None,
        "handledBy": None,
        "note": None,
    }


def seed_demo() -> tuple[list[dict], list[dict], int]:
    now = now_dt()
    rnd = random.Random(42)
    rows: list[tuple] = []

    for i, (line, station, problem, operator, ago, dur, by, note, ack, ack_by) in enumerate(BASE_SEED):
        created = now - timedelta(minutes=ago)
        rows.append((created, line, station, problem, operator, dur, by, note, ack, ack_by))

    # 6 hari sebelumnya: 5-8 andon/hari dari pola masalah yang sama.
    closed_patterns = [r for r in BASE_SEED if r[5] is not None]
    for day in range(6, 0, -1):
        for _ in range(rnd.randint(5, 8)):
            line, station, problem, operator, _, dur, by, note, _, _ = rnd.choice(closed_patterns)
            ago = day * 1440 + rnd.randint(0, 1300)
            created = now - timedelta(minutes=ago)
            rows.append((created, line, station, problem, operator, max(4, dur + rnd.randint(-5, 9)), by, note, rnd.randint(1, 5), None))

    rows.sort(key=lambda r: r[0])
    andons: list[dict] = []
    for seq, (created, line, station, problem, operator, dur, by, note, ack, ack_by) in enumerate(rows, start=1):
        a = _mk_andon(seq, line, station, problem, operator, created)
        if dur is not None:
            ack_ago = min(ack if ack is not None else 2, max(1, dur - 1))
            a["status"] = "closed"
            a["ackAt"] = created + timedelta(minutes=ack_ago)
            a["ackBy"] = by or "Leader"
            a["closedAt"] = created + timedelta(minutes=dur)
            a["handledBy"] = by or "Leader"
            a["note"] = note
        elif ack_by:
            a["status"] = "ack"
            a["ackAt"] = created + timedelta(minutes=ack or 2)
            a["ackBy"] = ack_by
        andons.append(a)

    # Hasil produksi: 3 shift/hari (8 jam) untuk 7 hari terakhir.
    production: list[dict] = []
    shift = 0
    while True:
        end = now - timedelta(hours=8 * shift)
        start = end - timedelta(hours=8)
        if start < now - timedelta(days=7):
            break
        for line, cycle in CYCLE_SEC.items():
            util = rnd.randint(72, 86) / 100
            total = int(450 * 60 / cycle * util)
            reject = int(round(total * rnd.randint(1, 4) / 100))
            production.append({
                "id": str(uuid.uuid4()),
                "line": line,
                "start": start,
                "end": end,
                "total": total,
                "reject": reject,
                "breakMin": 30,
                "cycleSec": cycle,
            })
        shift += 1

    production.sort(key=lambda p: p["end"])
    return andons, production, len(rows)


def init_state() -> None:
    if "andons" not in st.session_state:
        andons, production, seq = seed_demo()
        st.session_state.andons = andons
        st.session_state.production = production
        st.session_state.seq = seq
        st.session_state.leader_name = "Leader Andi"
        st.session_state.flash = ""


def reset_demo() -> None:
    andons, production, seq = seed_demo()
    st.session_state.andons = andons
    st.session_state.production = production
    st.session_state.seq = seq
    st.session_state.flash = "Data demo dimuat ulang."


def add_andon(line: str, station: str, problem: str, operator: str, danger: bool = False) -> dict:
    st.session_state.seq += 1
    andon = _mk_andon(
        st.session_state.seq, line, station, problem, operator or "-",
        now_dt(), danger=danger,
    )
    st.session_state.andons.append(andon)
    return andon


def ack_andon(andon: dict, by: str) -> None:
    if andon["status"] == "open":
        andon["status"] = "ack"
        andon["ackAt"] = now_dt()
        andon["ackBy"] = by or "Leader"


def close_andon(andon: dict, handled_by: str, note: str) -> None:
    if andon["status"] == "closed":
        return
    closed = now_dt()
    if not andon.get("ackAt"):
        andon["ackAt"] = closed
        andon["ackBy"] = handled_by or "Leader"
    andon["status"] = "closed"
    andon["closedAt"] = closed
    andon["handledBy"] = handled_by or "Leader"
    andon["note"] = note or "Ditangani via dashboard"


# ---------------------------------------------------------------------------
# OEE
# ---------------------------------------------------------------------------

def downtime_min(andons: list[dict], line: str, start: datetime, end: datetime, now: datetime) -> float:
    spans = []
    for a in andons:
        if a["line"] != line:
            continue
        s = max(start, a["createdAt"])
        e = min(end, a.get("closedAt") or now)
        if e > s:
            spans.append((s, e))
    spans.sort()
    total, last = 0.0, start
    for s, e in spans:
        if e > last:
            total += (e - max(s, last)).total_seconds() / 60
            last = e
    return total


def oee_of(andons: list[dict], records: list[dict], now: datetime) -> dict:
    planned = down = ideal = ideal_good = total = reject = 0.0
    for p in records:
        p_start, p_end = p["start"], p["end"]
        planned_min = (p_end - p_start).total_seconds() / 60 - p["breakMin"]
        planned += planned_min
        down += min(planned_min, downtime_min(andons, p["line"], p_start, p_end, now))
        ideal += p["total"] * p["cycleSec"] / 60
        ideal_good += (p["total"] - p["reject"]) * p["cycleSec"] / 60
        total += p["total"]
        reject += p["reject"]

    run = planned - down

    def div(a: float, b: float) -> float | None:
        return a / b if b > 0 else None

    return {
        "oee": div(ideal_good, planned),
        "availability": div(run, planned),
        "performance": div(ideal, run),
        "quality": div(ideal_good, ideal),
        "plannedMin": planned,
        "total": total,
        "reject": reject,
        "loss": {"availability": down, "performance": run - ideal, "quality": ideal - ideal_good},
    }


def oee_report(andons: list[dict], production: list[dict], days: int, line: str | None, now: datetime) -> dict:
    if days == 1:
        start_from = now - timedelta(days=1)
    else:
        start_from = (now - timedelta(days=days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)

    rows = [
        p for p in production
        if p["start"] >= start_from and (not line or p["line"] == line)
    ]

    if days == 1:
        starts = sorted({p["start"] for p in rows})
        trend = [
            {"t": t, **oee_of(andons, [p for p in rows if p["start"] == t], now)}
            for t in starts
        ]
    else:
        trend = []
        for i in range(days):
            d = (start_from + timedelta(days=i)).replace(hour=0, minute=0, second=0, microsecond=0)
            nxt = d + timedelta(days=1)
            trend.append({
                "t": d,
                **oee_of(andons, [p for p in rows if d <= p["start"] < nxt], now),
            })

    all_lines = sorted(set(CYCLE_SEC) | {p["line"] for p in production})
    return {
        "summary": oee_of(andons, rows, now),
        "lines": [
            {"line": l, **oee_of(andons, [p for p in rows if p["line"] == l], now)}
            for l in sorted({p["line"] for p in rows})
        ],
        "trend": trend,
        "records": sorted(rows, key=lambda p: p["start"], reverse=True),
        "allLines": all_lines,
    }


# ---------------------------------------------------------------------------
# Tampilan
# ---------------------------------------------------------------------------

def esc(value) -> str:
    return html.escape(str(value if value is not None else ""))


def inject_css() -> None:
    st.markdown(
        """
        <style>
          .block-container{padding-top:1.4rem;max-width:1250px}
          .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.75rem;margin:.15rem 0 1rem}
          .kpi{background:linear-gradient(160deg,#161c26,#11161f);border:1px solid #253044;
               border-radius:14px;padding:.85rem 1rem;display:flex;flex-direction:column;gap:.22rem}
          .kpi b{font-size:1.9rem;line-height:1.05;color:#f2f5f9;font-variant-numeric:tabular-nums}
          .kpi span{font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:#7f8ea6}
          .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:.75rem;margin:.2rem 0 1rem}
          .tile{border-radius:14px;padding:.9rem 1rem;border:1px solid #253044;background:#131923}
          .tile .name{font-weight:700;font-size:1rem;color:#e7edf6}
          .tile .state{font-size:.82rem;margin:.35rem 0 .3rem;color:#a9b8cd}
          .tile .sub{font-size:.76rem;color:#8593a8}
          .tile.normal{border-color:#1f6f43;background:linear-gradient(160deg,#10231a,#131923)}
          .tile.ack{border-color:#2d5f9e;background:linear-gradient(160deg,#101d2c,#131923)}
          .tile.l1{border-color:#8a7415;background:linear-gradient(160deg,#241f0e,#131923)}
          .tile.l2{border-color:#a3561a;background:linear-gradient(160deg,#2a1a0e,#131923)}
          .tile.l3{border-color:#a11f2f;background:linear-gradient(160deg,#2b0f13,#131923);
                   animation:pulse 1.6s infinite}
          @keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(229,57,53,.45)}
                           50%{box-shadow:0 0 0 10px rgba(229,57,53,0)}}
          .danger-banner{background:#7f1220;border:2px solid #ff4d4d;border-radius:14px;
                         padding:1rem 1.2rem;margin:.2rem 0 1rem;color:#fff;font-weight:700;
                         letter-spacing:.06em;animation:pulse 1.6s infinite}
          .danger-banner small{display:block;font-weight:400;letter-spacing:0;margin-top:.3rem;color:#ffd9d9}
          .clock{font-variant-numeric:tabular-nums;font-size:1.05rem;color:#9fb0c7}
          .muted{color:#8593a8;font-size:.85rem}
          div[data-testid="stTabs"] button{font-weight:600}
        </style>
        """,
        unsafe_allow_html=True,
    )


def kpi_cards(items: list[tuple[str, str]]) -> None:
    cells = "".join(
        f'<div class="kpi"><b>{esc(value)}</b><span>{esc(label)}</span></div>'
        for value, label in items
    )
    st.markdown(f'<div class="kpis">{cells}</div>', unsafe_allow_html=True)


def andons_frame(andons: list[dict], now: datetime) -> pd.DataFrame:
    rows = []
    for a in andons:
        status = level_badge(level_of(a, now)) if a["status"] != "closed" else "✅ CLOSED"
        rows.append({
            "ID": a["id"],
            "Line": a["line"],
            "Station": a["station"],
            "Masalah": a["problem"],
            "Kategori": a["category"],
            "PIC": a["pic"],
            "Operator": a["operator"],
            "Status": status,
            "Respon (mnt)": resp_min(a),
            "Durasi (mnt)": round(duration_min(a, now), 1),
            "Catatan": a.get("note") or "",
        })
    return pd.DataFrame(rows)


@st.dialog("Tutup andon")
def close_andon_dialog(andon_id: str) -> None:
    andons = st.session_state.andons
    andon = next((a for a in andons if a["id"] == andon_id), None)
    if andon is None:
        st.error("Andon tidak ditemukan.")
        return
    st.markdown(f"**{andon['id']}** · {andon['line']} / {andon['station']}")
    st.markdown(f"{andon['problem']}  \n<span class='muted'>{andon['category']} → {andon['pic']}</span>", unsafe_allow_html=True)
    name = st.text_input("Ditangani oleh", key=f"close_by_{andon_id}")
    note = st.text_area("Tindakan yang dilakukan", key=f"close_note_{andon_id}", placeholder="Contoh: ganti socket nutrunner")
    if st.button("✅ Tutup andon", type="primary", width="stretch", key=f"close_submit_{andon_id}"):
        close_andon(andon, name, note)
        st.session_state.leader_name = name or st.session_state.leader_name
        st.session_state.flash = f"{andon_id} ditutup oleh {name or 'Leader'}."
        st.rerun()


def render_status(now: datetime) -> None:
    andons = st.session_state.andons
    active = sorted([a for a in andons if a["status"] != "closed"], key=lambda a: a["createdAt"])
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    today = [a for a in andons if a["createdAt"] >= today_start]
    closed_today = [a for a in today if a["status"] == "closed"]
    responses = [r for r in (resp_min(a) for a in today) if r is not None]
    down_today = sum(duration_min(a, now) for a in today)

    danger = [a for a in active if a["danger"] and a["status"] == "open"]
    if danger:
        lines_html = "".join(
            f"<small>{esc(a['id'])} · {esc(a['line'])} / {esc(a['station'])} — {esc(a['problem'])}</small>"
            for a in danger
        )
        st.markdown(
            f'<div class="danger-banner">⚠️ BAHAYA — KONDISI TIDAK AMAN ⚠️{lines_html}</div>',
            unsafe_allow_html=True,
        )

    st.markdown(f'<div class="clock">🕒 {esc(fmt_time(now))} WIB</div>', unsafe_allow_html=True)
    kpi_cards([
        (str(len(active)), "Andon aktif"),
        (str(len(today)), "Andon hari ini"),
        (f"{down_today:.0f}", "Downtime hari ini (mnt)"),
        (r1(sum(responses) / len(responses)) if responses else "–", "Respon rata-rata (mnt)"),
        (r1(sum(duration_min(a, now) for a in closed_today) / len(closed_today)) if closed_today else "–", "MTTR (mnt)"),
        (str(sum(1 for a in today if a["danger"])), "Andon bahaya"),
    ])

    lines = sorted(set(DEFAULT_LINES) | {a["line"] for a in andons})
    tiles = []
    for line in lines:
        mine = [a for a in active if a["line"] == line]
        if not mine:
            tiles.append(f'<div class="tile normal"><div class="name">{esc(line)}</div><div class="state">● Normal</div></div>')
            continue
        worst = max((level_of(a, now) for a in mine), key=lambda lv: LEVEL_RANK[lv])
        oldest = mine[0]
        if worst == "ack":
            state = f"🔧 sedang ditangani {esc(oldest.get('ackBy') or '')}"
        else:
            state = f"▲ {len(mine)} andon · {esc(LEVEL_LABEL[worst])}"
        danger_mark = "⚠️ BAHAYA — " if oldest["danger"] else ""
        tiles.append(
            f'<div class="tile {worst}"><div class="name">{esc(line)}</div>'
            f'<div class="state">{state}</div>'
            f'<div class="sub">{danger_mark}{esc(oldest["station"])} — {esc(oldest["problem"])}</div>'
            f'<div class="sub">sejak {esc(fmt_dur(minutes_between(oldest["createdAt"], now)))}</div></div>'
        )
    st.markdown(f'<div class="tiles">{"".join(tiles)}</div>', unsafe_allow_html=True)

    st.subheader("Andon aktif")
    if active:
        cols = ["ID", "Line", "Station", "Masalah", "Kategori", "PIC", "Operator", "Status", "Respon (mnt)", "Durasi (mnt)"]
        frame = andons_frame(active, now)[cols]
        st.dataframe(frame, hide_index=True, width="stretch")
    else:
        st.success("Tidak ada andon aktif 👍")

    st.subheader("Baru selesai")
    closed = sorted([a for a in andons if a["status"] == "closed"], key=lambda a: a["closedAt"], reverse=True)[:8]
    if closed:
        frame = andons_frame(closed, now)[["ID", "Line", "Masalah", "Operator", "Respon (mnt)", "Durasi (mnt)", "Catatan"]]
        st.dataframe(frame, hide_index=True, width="stretch")
    else:
        st.caption("Belum ada andon yang selesai.")


def render_actions(now: datetime) -> None:
    andons = st.session_state.andons
    active = sorted([a for a in andons if a["status"] != "closed"], key=lambda a: a["createdAt"])
    st.subheader("Tindakan")
    if not active:
        st.caption("Tidak ada andon aktif.")
        return
    for andon in active:
        level = level_of(andon, now)
        with st.container(border=True):
            info, actions = st.columns([4, 1.4])
            with info:
                st.markdown(
                    f"**{esc(andon['id'])}** · {esc(andon['line'])} / {esc(andon['station'])} — {esc(level_badge(level))}  \n"
                    f"{esc(andon['problem'])}  \n"
                    f"<span class='muted'>{esc(andon['category'])} → {esc(andon['pic'])} · {esc(andon['operator'])}"
                    f" · sejak {esc(fmt_dur(minutes_between(andon['createdAt'], now)))}</span>",
                    unsafe_allow_html=True,
                )
            with actions:
                if andon["status"] == "open":
                    if st.button("👀 Ke lokasi", key=f"ack_{andon['id']}", width="stretch"):
                        ack_andon(andon, st.session_state.leader_name)
                        st.session_state.flash = f"{andon['id']} ditangani oleh {st.session_state.leader_name}."
                        st.rerun()
                if st.button("✅ Tangani", key=f"close_{andon['id']}", width="stretch"):
                    close_andon_dialog(andon["id"])


@st.fragment(run_every="3s")
def live_status_fragment() -> None:
    render_status(now_dt())


def render_live_tab() -> None:
    now = now_dt()
    if st.session_state.get("live_refresh", True):
        live_status_fragment()
    else:
        render_status(now)
        if st.button("🔄 Refresh", key="refresh_live"):
            st.rerun()
    render_actions(now_dt())


def render_analysis_tab() -> None:
    now = now_dt()
    andons = st.session_state.andons
    c1, c2 = st.columns([1, 1])
    with c1:
        days = st.radio("Periode", [1, 7, 30], index=1, horizontal=True, format_func=lambda d: {1: "24 jam", 7: "7 hari", 30: "30 hari"}[d], key="an_days")
    lines = sorted({a["line"] for a in andons})
    with c2:
        line = st.selectbox("Line", ["Semua"] + lines, key="an_line")
    line_filter = None if line == "Semua" else line

    start_from = now - timedelta(days=days)
    rows = [a for a in andons if a["createdAt"] >= start_from and (not line_filter or a["line"] == line_filter)]
    rows = [{**a, "min": duration_min(a, now)} for a in rows]
    total = sum(a["min"] for a in rows)
    responses = [r for r in (resp_min(a) for a in rows) if r is not None]
    closed = [a for a in rows if a["status"] == "closed"]

    kpi_cards([
        (str(len(rows)), "Jumlah andon"),
        (f"{total:.0f}", "Total downtime (mnt)"),
        (r1(sum(responses) / len(responses)) if responses else "–", "Respon rata-rata (mnt)"),
        (r1(sum(a["min"] for a in closed) / len(closed)) if closed else "–", "MTTR (mnt)"),
    ])

    if not rows:
        st.info("Tidak ada data pada periode/filter ini.")
        return

    def group(key: str) -> list[dict]:
        acc: dict[str, dict] = {}
        for a in rows:
            k = a.get(key) or "-"
            item = acc.setdefault(k, {"name": k, "min": 0.0, "count": 0, "pic": a.get("pic")})
            item["min"] += a["min"]
            item["count"] += 1
        return sorted(acc.values(), key=lambda x: x["min"], reverse=True)

    pct = (lambda v: round(v / total * 100)) if total else (lambda v: 0)

    st.subheader("Pareto downtime per masalah")
    cumulative = 0.0
    pareto = []
    for item in group("problem"):
        cumulative += item["min"]
        pareto.append({
            "Masalah": item["name"],
            "Downtime": round(item["min"], 1),
            "Jumlah": item["count"],
            "Kumulatif": pct(cumulative),
        })
    pdf = pd.DataFrame(pareto)
    bars = (
        alt.Chart(pdf)
        .mark_bar(color="#e4572e", cornerRadiusTopLeft=4, cornerRadiusTopRight=4)
        .encode(
            x=alt.X("Masalah:N", sort=None, axis=alt.Axis(labelAngle=-30, title=None)),
            y=alt.Y("Downtime:Q", title="Menit"),
            tooltip=["Masalah", "Downtime", "Jumlah", "Kumulatif"],
        )
    )
    line_chart = (
        alt.Chart(pdf)
        .mark_line(color="#ffd166", point=alt.OverlayMarkDef(color="#ffd166", size=55))
        .encode(
            x=alt.X("Masalah:N", sort=None),
            y=alt.Y("Kumulatif:Q", title="Kumulatif %", axis=alt.Axis(orient="right")),
        )
    )
    rule = (
        alt.Chart(pd.DataFrame({"y": [80]}))
        .mark_rule(color="#ef476f", strokeDash=[5, 4])
        .encode(y="y:Q")
    )
    st.altair_chart(
        (bars + line_chart + rule).resolve_scale(y="independent").properties(height=330),
        width="stretch",
    )
    st.caption("Batang = downtime (menit). Garis = kumulatif %. Garis putus-putus = batas vital few 80%.")

    c1, c2 = st.columns(2)
    with c1:
        st.subheader("Downtime per kategori 4M")
        cat = pd.DataFrame([
            {"Kategori": f"{g['name']} → {g['pic'] or '-'}", "Downtime": round(g["min"], 1), "Jumlah": g["count"]}
            for g in group("category")
        ])
        chart = (
            alt.Chart(cat)
            .mark_bar(color="#4dabf7", cornerRadiusTopRight=4, cornerRadiusBottomRight=4)
            .encode(
                x=alt.X("Downtime:Q", title="Menit"),
                y=alt.Y("Kategori:N", sort="-x", title=None),
                tooltip=["Kategori", "Downtime", "Jumlah"],
            )
            .properties(height=260)
        )
        st.altair_chart(chart, width="stretch")
    with c2:
        st.subheader("Downtime per line")
        by_line = pd.DataFrame([
            {"Line": g["name"], "Downtime": round(g["min"], 1), "Jumlah": g["count"]}
            for g in group("line")
        ])
        chart = (
            alt.Chart(by_line)
            .mark_bar(color="#63e6be", cornerRadiusTopRight=4, cornerRadiusBottomRight=4)
            .encode(
                x=alt.X("Downtime:Q", title="Menit"),
                y=alt.Y("Line:N", sort="-x", title=None),
                tooltip=["Line", "Downtime", "Jumlah"],
            )
            .properties(height=260)
        )
        st.altair_chart(chart, width="stretch")

    st.subheader("Downtime per jam" if days == 1 else "Downtime per hari")
    if days == 1:
        start = (now - timedelta(hours=23)).replace(minute=0, second=0, microsecond=0)
        step, buckets_n = timedelta(hours=1), 24
        label = lambda t: t.strftime("%H:00")
    else:
        start = (now - timedelta(days=days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
        step, buckets_n = timedelta(days=1), days
        label = fmt_day

    buckets = [{"t": start + i * step, "Downtime": 0.0, "Jumlah": 0} for i in range(buckets_n)]
    for a in rows:
        idx = int((a["createdAt"] - start) / step)
        if 0 <= idx < buckets_n:
            buckets[idx]["Downtime"] += a["min"]
            buckets[idx]["Jumlah"] += 1
    tdf = pd.DataFrame(buckets)
    tdf["Waktu"] = tdf["t"].map(label)
    chart = (
        alt.Chart(tdf)
        .mark_bar(color="#845ef7")
        .encode(
            x=alt.X("Waktu:N", sort=None, title=None),
            y=alt.Y("Downtime:Q", title="Menit"),
            tooltip=["Waktu", "Downtime", "Jumlah"],
        )
        .properties(height=260)
    )
    st.altair_chart(chart, width="stretch")


def render_oee_tab() -> None:
    now = now_dt()
    andons = st.session_state.andons
    production = st.session_state.production

    c1, c2 = st.columns([1, 1])
    with c1:
        days = st.radio("Periode", [1, 7, 30], index=1, horizontal=True, format_func=lambda d: {1: "24 jam", 7: "7 hari", 30: "30 hari"}[d], key="oee_days")
    all_lines = sorted(set(CYCLE_SEC) | {p["line"] for p in production})
    with c2:
        line = st.selectbox("Line", ["Semua"] + all_lines, key="oee_line")
    line_filter = None if line == "Semua" else line

    report = oee_report(andons, production, days, line_filter, now)
    summary = report["summary"]
    kpi_cards([
        (p100(summary["oee"]), "OEE"),
        (p100(summary["availability"]), "Availability"),
        (p100(summary["performance"]), "Performance"),
        (p100(summary["quality"]), "Quality"),
        (f"{summary['plannedMin']:.0f}", "Waktu terencana (mnt)"),
        (oee_status(summary["oee"]), "Status"),
    ])
    st.caption(f"Target OEE {OEE_TARGET * 100:.0f}%. {oee_status(summary['oee'])}.")

    if not report["records"]:
        st.info("Belum ada catatan produksi pada periode/filter ini.")

    if report["lines"]:
        st.subheader("OEE per line")
        ldf = pd.DataFrame([
            {
                "Line": r["line"],
                "OEE": p100(r["oee"]),
                "Availability": p100(r["availability"]),
                "Performance": p100(r["performance"]),
                "Quality": p100(r["quality"]),
                "Status": oee_status(r["oee"]),
                "Produksi / reject": f"{int(r['total'])} / {int(r['reject'])}",
            }
            for r in report["lines"]
        ])
        st.dataframe(ldf, hide_index=True, width="stretch")

    if report["trend"]:
        st.subheader("OEE per waktu mulai shift" if days == 1 else "OEE per hari")
        trend_rows = []
        for t in report["trend"]:
            trend_rows.append({
                "Periode": t["t"].strftime("%H:%M") if days == 1 else fmt_day(t["t"]),
                "OEE": None if t["oee"] is None else round(t["oee"] * 100, 1),
                "Availability": None if t["availability"] is None else round(t["availability"] * 100, 1),
                "Performance": None if t["performance"] is None else round(t["performance"] * 100, 1),
                "Quality": None if t["quality"] is None else round(t["quality"] * 100, 1),
            })
        tdf = pd.DataFrame(trend_rows).melt("Periode", var_name="Metrik", value_name="Persen").dropna()
        if not tdf.empty:
            chart = (
                alt.Chart(tdf)
                .mark_line(point=True)
                .encode(
                    x=alt.X("Periode:N", sort=None, title=None),
                    y=alt.Y("Persen:Q", title="%", scale=alt.Scale(domain=[0, 100])),
                    color=alt.Color("Metrik:N", title=None),
                    tooltip=["Periode", "Metrik", "Persen"],
                )
                .properties(height=300)
            )
            st.altair_chart(chart, width="stretch")

    st.divider()
    st.subheader("Input hasil produksi")
    prod_line = st.selectbox("Line produksi", all_lines, key="prod_line")
    with st.form("production_form", clear_on_submit=False):
        c1, c2, c3 = st.columns(3)
        with c1:
            day = st.date_input("Tanggal", value=now.date(), key="prod_date")
            start_time = st.time_input("Mulai", value=time(6, 0), key="prod_start")
        with c2:
            end_time = st.time_input("Selesai", value=time(14, 0), key="prod_end")
            break_min = st.number_input("Istirahat (mnt)", min_value=0, value=30, step=5, key="prod_break")
        with c3:
            total = st.number_input("Total produksi", min_value=0, value=100, step=1, key="prod_total")
            reject = st.number_input("Reject", min_value=0, value=1, step=1, key="prod_reject")
        cycle = st.number_input(
            "Cycle time ideal (detik/unit)", min_value=1.0,
            value=float(CYCLE_SEC.get(prod_line, 60)), step=1.0, key="prod_cycle",
        )
        submitted = st.form_submit_button("📥 Simpan hasil produksi", type="primary", width="stretch")

    if submitted:
        start_dt = datetime.combine(day, start_time, tzinfo=TZ)
        end_dt = datetime.combine(day, end_time, tzinfo=TZ)
        error = None
        if not end_dt > start_dt or (end_dt - start_dt) > timedelta(days=1):
            error = "Waktu selesai harus setelah waktu mulai, maksimal 24 jam."
        elif end_dt > now + timedelta(minutes=5):
            error = "Waktu selesai tidak boleh di masa depan."
        elif reject > total:
            error = "Reject harus antara 0 dan total."
        elif break_min >= (end_dt - start_dt).total_seconds() / 60:
            error = "Istirahat harus lebih pendek dari durasi produksi."
        elif any(p["line"] == prod_line and p["start"] < end_dt and p["end"] > start_dt for p in production):
            error = f"Periode bertabrakan dengan catatan produksi lain di {prod_line}."
        if error:
            st.error(error)
        else:
            production.append({
                "id": str(uuid.uuid4()),
                "line": prod_line,
                "start": start_dt,
                "end": end_dt,
                "total": int(total),
                "reject": int(reject),
                "breakMin": int(break_min),
                "cycleSec": float(cycle),
            })
            st.session_state.flash = f"Hasil produksi {prod_line} tersimpan."
            st.rerun()

    if report["records"]:
        st.subheader("Catatan produksi terbaru")
        rec = pd.DataFrame([
            {
                "Line": p["line"],
                "Mulai": fmt_time(p["start"]),
                "Selesai": fmt_time(p["end"]),
                "Total": p["total"],
                "Reject": p["reject"],
                "Cycle (s)": p["cycleSec"],
                "ID": p["id"],
            }
            for p in report["records"][:25]
        ])
        st.dataframe(rec.drop(columns=["ID"]), hide_index=True, width="stretch")
        choices = {f"{p['line']} · {fmt_time(p['start'])}": p["id"] for p in report["records"][:25]}
        c1, c2 = st.columns([3, 1])
        with c1:
            pick = st.selectbox("Hapus catatan (salah input)", ["—"] + list(choices), key="del_prod")
        with c2:
            st.write("")
            st.write("")
            if st.button("🗑 Hapus", width="stretch", disabled=(pick == "—")):
                st.session_state.production = [p for p in production if p["id"] != choices[pick]]
                st.session_state.flash = "Catatan produksi dihapus."
                st.rerun()


def render_history_tab() -> None:
    now = now_dt()
    andons = st.session_state.andons
    lines = sorted({a["line"] for a in andons})
    cats = sorted({a["category"] for a in andons})

    c1, c2, c3 = st.columns(3)
    with c1:
        date_range = st.date_input(
            "Rentang tanggal",
            value=(now.date() - timedelta(days=7), now.date()),
            key="h_dates",
        )
    with c2:
        line = st.selectbox("Line", ["Semua"] + lines, key="h_line")
    with c3:
        cat = st.selectbox("Kategori 4M", ["Semua"] + cats, key="h_cat")
    c4, c5 = st.columns([1, 2])
    with c4:
        status = st.selectbox("Status", ["Semua", "open", "ack", "closed"], format_func=lambda s: {"Semua": "Semua", "open": "Open", "ack": "Ditangani", "closed": "Closed"}[s], key="h_status")
    with c5:
        query = st.text_input("Cari (masalah, station, catatan, operator…)", key="h_text")

    if isinstance(date_range, (tuple, list)) and len(date_range) == 2:
        first, last = date_range
    else:
        first = last = date_range
    q = query.strip().lower()

    def keep(a: dict) -> bool:
        d = a["createdAt"].date()
        if d < first or d > last:
            return False
        if line != "Semua" and a["line"] != line:
            return False
        if cat != "Semua" and a["category"] != cat:
            return False
        if status != "Semua" and a["status"] != status:
            return False
        if q:
            hay = " ".join(str(a.get(k) or "") for k in ("problem", "station", "note", "operator", "handledBy", "ackBy", "id")).lower()
            if q not in hay:
                return False
        return True

    rows = sorted([a for a in andons if keep(a)], key=lambda a: a["createdAt"], reverse=True)
    total = sum(duration_min(a, now) for a in rows)
    closed = [a for a in rows if a["status"] == "closed"]
    responses = [r for r in (resp_min(a) for a in rows) if r is not None]
    st.caption(
        f"{len(rows)} andon · downtime {total:.1f} menit · respon rata-rata "
        f"{(sum(responses) / len(responses)):.1f} menit · MTTR "
        f"{(sum(duration_min(a, now) for a in closed) / len(closed)):.1f} menit"
        if rows and responses and closed else f"{len(rows)} andon · downtime {total:.1f} menit"
    )

    if rows:
        frame = andons_frame(rows, now)
        frame.insert(1, "Waktu", [fmt_time(a["createdAt"]) for a in rows])
        st.dataframe(frame.drop(columns=["PIC"]), hide_index=True, width="stretch")

        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\r\n")
        cols = ["id", "createdAt", "line", "station", "problem", "category", "pic", "operator", "status", "ackAt", "ackBy", "closedAt", "handledBy", "responMenit", "durasiMenit", "note"]
        writer.writerow(cols)
        for a in rows:
            writer.writerow([
                a["id"],
                a["createdAt"].strftime("%Y-%m-%d %H:%M:%S"),
                a["line"], a["station"], a["problem"], a["category"], a["pic"], a["operator"],
                a["status"],
                a["ackAt"].strftime("%Y-%m-%d %H:%M:%S") if a.get("ackAt") else "",
                a.get("ackBy") or "",
                a["closedAt"].strftime("%Y-%m-%d %H:%M:%S") if a.get("closedAt") else "",
                a.get("handledBy") or "",
                "" if resp_min(a) is None else round(resp_min(a), 1),
                round(duration_min(a, now), 1),
                a.get("note") or "",
            ])
        st.download_button(
            "⬇ Ekspor CSV",
            data=("\ufeff" + buf.getvalue()).encode("utf-8"),
            file_name=f"andon-{now.date().isoformat()}.csv",
            mime="text/csv",
            width="content",
        )
    else:
        st.info("Tidak ada data untuk filter ini.")


HAZARDS = [
    ("Api / kebakaran", "Kondisi bahaya: api / kebakaran"),
    ("Asap / gas", "Kondisi bahaya: asap dan bau gas"),
    ("Cedera operator", "Kondisi bahaya: operator cedera"),
]


def render_operator_tab() -> None:
    st.subheader("Tarik Andon")
    st.caption("Simulasi panel operator di lantai produksi. Andon langsung masuk ke dashboard.")
    line = st.selectbox("Line", DEFAULT_LINES, key="op_line")
    config = LINES[line]
    c1, c2 = st.columns(2)
    with c1:
        station = st.selectbox("Station", config["stations"], key=f"op_station_{line}")
    with c2:
        operator = st.text_input("Operator", value="Budi", key="op_operator")
    problem = st.selectbox("Masalah", config["problems"] + ["Lainnya…"], key=f"op_problem_{line}")
    other = ""
    if problem == "Lainnya…":
        other = st.text_input("Tulis masalah", key=f"op_other_{line}", placeholder="Contoh: kompresor berbunyi kasar")
    danger = st.checkbox("Tandai sebagai BAHAYA (keselamatan)", key="op_danger")
    final_problem = other.strip() if problem == "Lainnya…" else problem

    if st.button("🚨 TARIK ANDON", type="primary", width="stretch"):
        if not final_problem:
            st.error("Masalah wajib diisi.")
        else:
            a = add_andon(line, station, final_problem, operator.strip() or "-", danger=danger)
            st.session_state.flash = f"Andon {a['id']} terkirim: {line} / {station}."
            st.rerun()

    st.divider()
    st.subheader("⚠️ Tombol BAHAYA")
    st.caption("Dua sentuhan, tanpa mengetik: langsung dieskalasi ke semua level (L1–L3).")
    cols = st.columns(len(HAZARDS))
    for col, (label, text) in zip(cols, HAZARDS):
        with col:
            if st.button(f"⚠ {label}", key=f"hazard_{label}", width="stretch"):
                a = add_andon(line, station, text, operator.strip() or "-", danger=True)
                st.session_state.flash = f"BAHAYA {a['id']} terkirim: {line} / {station}. Tetap di tempat aman."
                st.rerun()

    st.divider()
    st.subheader("Andon aktif saat ini")
    active = sorted([a for a in st.session_state.andons if a["status"] != "closed"], key=lambda a: a["createdAt"])
    if active:
        now = now_dt()
        st.dataframe(
            andons_frame(active, now)[["ID", "Line", "Station", "Masalah", "Operator", "Status", "Durasi (mnt)"]],
            hide_index=True,
            width="stretch",
        )
    else:
        st.caption("Tidak ada andon aktif.")


# ---------------------------------------------------------------------------
# Halaman utama
# ---------------------------------------------------------------------------

st.set_page_config(page_title="Andon Demo — Streamlit", page_icon="🚨", layout="wide")
inject_css()
init_state()

flash = st.session_state.pop("flash", "")
if flash:
    st.success(flash)

with st.sidebar:
    st.markdown("## 🚨 Andon Demo")
    st.caption("Andon Call & Eskalasi Berjenjang · versi Streamlit mandiri")
    st.text_input("Nama leader (untuk ack/tutup)", key="leader_name")
    st.toggle("Live update (3 detik)", key="live_refresh", value=True)
    st.divider()
    active = [a for a in st.session_state.andons if a["status"] != "closed"]
    st.metric("Andon aktif", len(active))
    st.metric("Total data demo", len(st.session_state.andons))
    st.divider()
    if st.button("♻️ Muat ulang data demo", width="stretch"):
        reset_demo()
        st.rerun()
    st.caption(
        "Semua data disimpan di sesi browser ini dan hilang saat app di-restart. "
        "Tidak ada Telegram/n8n — untuk demo dashboard & alur eskalasi."
    )

tab_live, tab_analysis, tab_oee, tab_history, tab_operator = st.tabs(
    ["Live", "Analisis", "OEE", "Riwayat", "Operator"]
)
with tab_live:
    render_live_tab()
with tab_analysis:
    render_analysis_tab()
with tab_oee:
    render_oee_tab()
with tab_history:
    render_history_tab()
with tab_operator:
    render_operator_tab()
