"""台灣不動產市場觀察 — data fetcher.

Builds data/re.json from official open data only:
  * 內政部 實價登錄 批次資料 (plvr.land.moi.gov.tw) — sales, pre-sales, rentals
  * 內政部 統計查詢網 (statis.moi.gov.tw) — 建物登記(買賣/第一次登記/拍賣/繼承/贈與),
    建照/使照, 都市地價指數
  * 中央銀行 (cpx.cbc.gov.tw + 五大銀行新聞稿附表) — 房貸/建築貸款餘額, 新承做房貸利率, 公債殖利率
  * 臺灣證券交易所 — 建材營造類指數
  * 臺北市政府 — 住宅價格月指數

Usage:  python scripts/fetch.py            (incremental)
        python scripts/fetch.py --no-lvr   (skip 實價登錄 download)
Pure stdlib + requests + openpyxl.
"""
from __future__ import annotations

import csv
import datetime as dt
import gzip
import io
import json
import re
import statistics
import sys
import time
import zipfile
from collections import defaultdict
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CACHE = ROOT / "cache"
LVR_CACHE = CACHE / "lvr"
OUT = DATA / "re.json"
PING = 3.30579  # m² per 坪

csv.field_size_limit(2**31 - 1)  # some 實價登錄 rows carry huge 備註 fields

S = requests.Session()
S.headers["User-Agent"] = "Mozilla/5.0 (tw-real-estate-watch)"

TODAY = dt.date.today()
ERRORS: list[str] = []

COUNTIES = ["臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市", "基隆市", "新竹市", "新竹縣",
            "苗栗縣", "彰化縣", "南投縣", "雲林縣", "嘉義市", "嘉義縣", "屏東縣", "宜蘭縣", "花蓮縣",
            "臺東縣", "澎湖縣", "金門縣", "連江縣"]
LVR_CODE = {"a": "臺北市", "b": "臺中市", "c": "基隆市", "d": "臺南市", "e": "高雄市", "f": "新北市",
            "g": "宜蘭縣", "h": "桃園市", "i": "嘉義市", "j": "新竹縣", "k": "苗栗縣", "m": "南投縣",
            "n": "彰化縣", "o": "新竹市", "p": "雲林縣", "q": "嘉義縣", "t": "屏東縣", "u": "花蓮縣",
            "v": "臺東縣", "w": "金門縣", "x": "澎湖縣", "z": "連江縣"}
BTYPES = {"公寓": "apt", "華廈": "mid", "住宅大樓": "tower", "透天厝": "house", "套房": "suite"}
EXCLUDE_NOTE = ("親友", "特殊關係", "員工", "債權債務", "瑕疵", "急買急賣", "政府機關", "法拍", "拍賣",
                "毛胚", "含增建", "受債權", "持分", "工業住宅")


def log(msg: str) -> None:
    print(f"{dt.datetime.now():%H:%M:%S} {msg}", flush=True)


def get(url: str, timeout: int = 60, tries: int = 3) -> requests.Response:
    for i in range(tries):
        try:
            r = S.get(url, timeout=timeout)
            r.raise_for_status()
            return r
        except Exception as e:  # noqa: BLE001
            if i == tries - 1:
                raise
            log(f"  retry {url[:80]}: {e}")
            time.sleep(3 * (i + 1))
    raise RuntimeError("unreachable")


def num(x):
    if x is None:
        return None
    if isinstance(x, (int, float)):
        return float(x)
    x = str(x).replace(",", "").strip()
    if x in ("", "-", "--", "…", "...", "NA"):
        return None
    try:
        return float(x)
    except ValueError:
        return None


def roc_ym(s: str) -> str | None:
    """'1150902' -> '2026-09'."""
    s = (s or "").strip()
    if not re.fullmatch(r"\d{6,7}", s):
        return None
    s = s.zfill(7)
    y, m = int(s[:3]) + 1911, int(s[3:5])
    if not (1 <= m <= 12):
        return None
    return f"{y}-{m:02d}"


def q_of(ym: str) -> str:
    y, m = ym.split("-")
    return f"{y}Q{(int(m) - 1) // 3 + 1}"


def med(v: list[float]) -> float | None:
    return round(statistics.median(v), 2) if v else None


def pct(v: list[float], p: float) -> float | None:
    if not v:
        return None
    v = sorted(v)
    k = (len(v) - 1) * p
    f = int(k)
    c = min(f + 1, len(v) - 1)
    return round(v[f] + (v[c] - v[f]) * (k - f), 2)


# ───────────────────────────── 實價登錄 ─────────────────────────────

def _col(header: list[str], *names: str) -> int:
    for n in names:
        for i, h in enumerate(header):
            if h.startswith(n):
                return i
    raise KeyError(names)


def parse_lvr_zip(blob: bytes) -> list[list]:
    """Return compact residential records:
    [county, ym, kind(s/p/r), btype, unit(萬/坪 or 元/坪/月), total(萬 or 元), area坪, age]"""
    z = zipfile.ZipFile(io.BytesIO(blob))
    out: list[list] = []
    names = set(z.namelist())
    for code, county in LVR_CODE.items():
        for kind, suffix in (("s", "a"), ("p", "b"), ("r", "c")):
            fn = f"{code}_lvr_land_{suffix}.csv"
            if fn not in names:
                continue
            rows = list(csv.reader(io.StringIO(z.read(fn).decode("utf-8-sig", "replace"))))
            if len(rows) < 3:
                continue
            h = rows[0]
            try:
                c_target = _col(h, "交易標的")
                c_date = _col(h, "交易年月日", "租賃年月日")
                c_cnt = _col(h, "交易筆棟數", "租賃筆棟數")
                c_type = _col(h, "建物型態")
                c_use = _col(h, "主要用途")
                c_built = _col(h, "建築完成年月")
                c_area = _col(h, "建物移轉總面積", "建物總面積")
                c_total = _col(h, "總價元", "總額元")
                c_parea = _col(h, "車位移轉總面積", "車位面積")
                c_ptotal = _col(h, "車位總價元", "車位總額元")
                c_note = _col(h, "備註")
                c_id = _col(h, "編號")
            except KeyError as e:
                ERRORS.append(f"lvr header {fn}: {e}")
                continue
            c_cancel = h.index("解約情形") if "解約情形" in h else None
            c_rtype = h.index("出租型態") if "出租型態" in h else None
            seen = set()
            for r in rows[2:]:
                if len(r) < len(h) - 2:
                    continue
                rid = r[c_id]
                if rid in seen:
                    continue
                seen.add(rid)
                if "建物" not in r[c_target] and "房屋" not in r[c_target]:
                    continue
                if "住" not in r[c_use]:
                    continue
                bt = next((v for k, v in BTYPES.items() if r[c_type].startswith(k)), None)
                if not bt:
                    continue
                note = r[c_note]
                if any(x in note for x in EXCLUDE_NOTE):
                    continue
                if c_cancel is not None and r[c_cancel].strip():
                    continue
                m = re.search(r"建物(\d+)", r[c_cnt])
                if not m or m.group(1) != "1":
                    continue
                ym = roc_ym(r[c_date])
                if not ym or ym < "2012-01" or ym > TODAY.strftime("%Y-%m"):
                    continue
                total, area = num(r[c_total]), num(r[c_area])
                ptotal, parea = num(r[c_ptotal]) or 0, num(r[c_parea]) or 0
                if not total or not area:
                    continue
                a = (area - parea) / PING
                if a < 3:
                    continue
                age = None
                b = (r[c_built] or "").strip()
                if re.fullmatch(r"\d{6,7}", b):
                    by = int(b.zfill(7)[:3]) + 1911
                    age = max(0, int(ym[:4]) - by)
                if kind == "r":
                    if c_rtype is not None and not r[c_rtype].startswith("整棟"):
                        continue
                    unit = (total - ptotal) / a  # 元/坪/月
                    if not (80 <= unit <= 15000):
                        continue
                    out.append([county, ym, kind, bt, round(unit, 1), round(total), round(a, 1), age])
                else:
                    unit = (total - ptotal) / a / 1e4  # 萬/坪
                    if not (3 <= unit <= 600):
                        continue
                    out.append([county, ym, kind, bt, round(unit, 2), round(total / 1e4, 1), round(a, 1), age])
    return out


def season_list() -> list[str]:
    out = []
    y, q = 105, 1
    last_q = (TODAY.month - 1) // 3  # completed quarters this year
    end_y, end_q = (TODAY.year - 1911, last_q) if last_q else (TODAY.year - 1912, 4)
    while (y, q) <= (end_y, end_q):
        out.append(f"{y}S{q}")
        q += 1
        if q == 5:
            y, q = y + 1, 1
    return out


def lvr_update() -> tuple[list[list], dict]:
    LVR_CACHE.mkdir(parents=True, exist_ok=True)
    seasons = season_list()
    have = []
    for s in seasons:
        f = LVR_CACHE / f"{s}.json.gz"
        if f.exists():
            have.append(s)
            continue
        url = f"https://plvr.land.moi.gov.tw/DownloadSeason?season={s}&type=zip&fileName=lvr_landcsv.zip"
        try:
            blob = get(url, timeout=300).content
        except Exception as e:  # noqa: BLE001
            ERRORS.append(f"lvr {s}: {e}")
            continue
        if blob[:2] != b"PK":
            log(f"  lvr {s}: not released yet")
            continue
        recs = parse_lvr_zip(blob)
        f.write_bytes(gzip.compress(json.dumps(recs, ensure_ascii=False).encode()))
        log(f"  lvr {s}: {len(recs):,} residential records")
        have.append(s)
        time.sleep(2)
    last_season = have[-1] if have else None
    # current-period batch (released every 1st/11th/21st) — keep each batch until its season file lands
    try:
        blob = get("https://plvr.land.moi.gov.tw/Download?type=zip&fileName=lvr_landcsv.zip", timeout=300).content
        if blob[:2] == b"PK":
            z = zipfile.ZipFile(io.BytesIO(blob))
            bt = z.read("build_time.xml").decode("utf-8", "replace") if "build_time.xml" in z.namelist() else ""
            m = re.search(r"(\d{3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", bt)
            if not m:
                raise RuntimeError(f"cannot read batch date from build_time.xml: {bt[:120]!r}")
            tag = f"{int(m.group(1)) + 1911}{int(m.group(2)):02d}{int(m.group(3)):02d}"  # registration start date
            f = LVR_CACHE / f"cur_{tag}.json.gz"
            if not f.exists():
                recs = parse_lvr_zip(blob)
                f.write_bytes(gzip.compress(json.dumps(recs, ensure_ascii=False).encode()))
                log(f"  lvr current batch {tag}: {len(recs):,}")
    except Exception as e:  # noqa: BLE001
        ERRORS.append(f"lvr current: {e}")
    # drop current-period batches already covered by a season file
    if last_season:
        y, q = int(last_season[:3]) + 1911, int(last_season[-1])
        season_end = dt.date(y, q * 3, 1) + dt.timedelta(days=32)
        season_end = season_end.replace(day=1)
        for f in LVR_CACHE.glob("cur_*.json.gz"):
            d = dt.datetime.strptime(f.name[4:12], "%Y%m%d").date()
            if d <= season_end:
                f.unlink()
    recs: list[list] = []
    for f in sorted(LVR_CACHE.glob("*.json.gz")):
        recs.extend(json.loads(gzip.decompress(f.read_bytes())))
    batches = sorted(f.name[4:12] for f in LVR_CACHE.glob("cur_*.json.gz"))
    meta = {"seasons": have, "last_season": last_season, "current_batches": batches}
    return recs, meta


def lvr_aggregate(recs: list[list], meta: dict) -> dict:
    """Quarterly per county + monthly for 全國/六都."""
    SIX = ["臺北市", "新北市", "桃園市", "臺中市", "臺南市", "高雄市"]
    qd: dict = defaultdict(lambda: defaultdict(list))   # (area, Q, key) -> list
    md: dict = defaultdict(lambda: defaultdict(list))
    for county, ym, kind, bt, unit, total, area, age in recs:
        if ym < "2016-01":
            continue
        q = q_of(ym)
        keys = [f"{kind}"]
        if kind == "s":
            keys.append(f"s_{bt}")
            if age is not None:
                keys.append("s_new" if age <= 5 else "s_old")
        for a in (county, "全國"):
            for k in keys:
                qd[(a, q)][k].append(unit)
            if kind in ("s", "p"):
                qd[(a, q)][f"{kind}_total"].append(total)
                if kind == "s" and age is not None:
                    qd[(a, q)]["s_age"].append(age)
                qd[(a, q)][f"{kind}_area"].append(area)
            if a == "全國" or a in SIX:
                md[(a, ym)][kind].append(unit)
                if kind == "s":
                    md[(a, ym)]["s_total"].append(total)
    quarterly: dict = defaultdict(dict)
    for (a, q), d in sorted(qd.items()):
        row = {}
        for k, v in d.items():
            if k.endswith("_total") or k.endswith("_area") or k == "s_age":
                row[k] = med(v)
            else:
                row[k] = med(v)
                row[k + "_n"] = len(v)
        if d.get("s"):
            row["s_p25"], row["s_p75"] = pct(d["s"], .25), pct(d["s"], .75)
        quarterly[a][q] = row
    monthly: dict = defaultdict(dict)
    for (a, ym), d in sorted(md.items()):
        monthly[a][ym] = {k: med(v) for k, v in d.items()} | {k + "_n": len(v) for k, v in d.items()}
    # data before the last released season's end is complete; later months are preliminary
    complete_through = None
    if meta.get("last_season"):
        s = meta["last_season"]
        y, q = int(s[:3]) + 1911, int(s[-1])
        # a deal must be registered within 30 days, so the last full month is ~1 month before season end
        m = q * 3 - 1
        complete_through = f"{y}-{m:02d}" if m >= 1 else f"{y - 1}-12"
    return {"quarterly": quarterly, "monthly": monthly, "complete_through": complete_through, **meta}


# ───────────────────────────── 內政部統計查詢網 ─────────────────────────────

MOI = ("https://statis.moi.gov.tw/micst/webMain.aspx?sys=220&kind=21&type=1&outmode=12&utf=1"
       "&compmode=0&outkind=3&rdm=re")
COD_COUNTY = "&codspc0=0,2,3,2,6,1,9,1,12,1,15,18,"


def moi_csv(q: str) -> list[list[str]]:
    r = get(MOI + q, timeout=120)
    r.encoding = "utf-8"
    rows = [x for x in csv.reader(io.StringIO(r.text.lstrip("﻿"))) if x and x[0].strip()]
    if not rows or len(rows) < 2:
        raise RuntimeError(f"empty MOI response {q[:60]}")
    return rows


def moi_period(label: str) -> str | None:
    m = re.match(r"\s*(\d+)年\s*(\d+)月", label)
    if m:
        return f"{int(m.group(1)) + 1911}-{int(m.group(2)):02d}"
    m = re.match(r"\s*(\d+)(上|下)半年", label)
    if m:
        return f"{int(m.group(1)) + 1911}H{1 if m.group(2) == '上' else 2}"
    return None


def norm_area(a: str) -> str:
    a = a.strip()
    return "全國" if a in ("區域別總計", "總計") else a


def roc_range_years(start_year: int) -> list[tuple[str, str]]:
    out = []
    for y in range(start_year, TODAY.year + 1):
        ry = y - 1911
        out.append((f"{ry}01", f"{ry}12"))
    return out


def moi_building(prev: dict | None) -> dict:
    """建物所有權登記 by month × county × item (棟數)."""
    items = {"買賣": "sale", "所有權第一次登記": "first", "拍賣": "auction", "繼承": "inherit",
             "贈與": "gift", "夫妻贈與": "spouse_gift", "信託": "trust", "移轉登記": "transfer"}
    series: dict = defaultdict(lambda: defaultdict(dict))  # area -> key -> ym -> value
    if prev:
        for a, d in prev.items():
            for k, v in d.items():
                series[a][k].update(v)
    start = 2015 if not prev else TODAY.year - 1
    for ym0, ym1 in roc_range_years(start):
        rows = moi_csv(f"&funid=c0510302&cycle=1&fldlst=11{COD_COUNTY}&codspc1=0,14,&ym={ym0}&ymt={ym1}")
        for r in rows[1:]:
            parts = [p.strip() for p in r[0].split("/")]
            if len(parts) != 3:
                continue
            ym, area, item = moi_period(parts[0]), norm_area(parts[1]), parts[2]
            if ym and item in items:
                v = num(r[1])
                series[area][items[item]][ym] = v if v is not None else 0
        time.sleep(1)
    return {a: {k: dict(sorted(v.items())) for k, v in d.items()} for a, d in series.items()}


def moi_permits(funid: str, prev: dict | None) -> dict:
    """建照 (c0850101) / 使照 (c0850201): 件數 total & 住宅, 樓地板面積 total & 住宅, 造價 住宅."""
    series: dict = defaultdict(lambda: defaultdict(dict))
    if prev:
        for a, d in prev.items():
            for k, v in d.items():
                series[a][k].update(v)
    start = 2015 if not prev else TODAY.year - 1
    for ym0, ym1 in roc_range_years(start):
        rows = moi_csv(f"&funid={funid}&cycle=1&fldspc=0,36,{COD_COUNTY}&ym={ym0}&ymt={ym1}")
        h = rows[0]
        # header: 件數, A..其他 (11), 總樓地板面積, A.. (11), 工程造價, A.. (11)
        i_cnt, i_area, i_cost = 1, 13, 25
        i_res = h.index("住宿類(H類)/住宅")
        off = i_res - i_cnt
        for r in rows[1:]:
            parts = [p.strip() for p in r[0].split("/")]
            if len(parts) != 2:
                continue
            ym, area = moi_period(parts[0]), norm_area(parts[1])
            if not ym:
                continue
            s = series[area]
            s["cnt"][ym] = num(r[i_cnt]) or 0
            s["res_cnt"][ym] = num(r[i_cnt + off]) or 0
            s["area"][ym] = num(r[i_area]) or 0
            s["res_area"][ym] = num(r[i_area + off]) or 0
            s["res_cost"][ym] = num(r[i_cost + off]) or 0
        time.sleep(1)
    return {a: {k: dict(sorted(v.items())) for k, v in d.items()} for a, d in series.items()}


def moi_land_index() -> dict:
    rows = moi_csv(f"&funid=c0540401&cycle=3&fldlst=1111&codspc0=0,2,3,2,6,1,9,1,12,1,15,16,"
                   f"&ym=9806&ymt={TODAY.year - 1911}12")
    out: dict = defaultdict(dict)
    for r in rows[1:]:
        parts = [p.strip() for p in r[0].split("/")]
        if len(parts) != 2:
            continue
        p, area = moi_period(parts[0]), norm_area(parts[1])
        if p:
            out[area][p] = {"all": num(r[1]), "res": num(r[2]), "com": num(r[3]), "ind": num(r[4])}
    return out


# ───────────────────────────── 中央銀行 ─────────────────────────────

def cpx(name: str) -> dict:
    return get(f"https://cpx.cbc.gov.tw/API/DataAPI/Get?FileName={name}").json()


def cpx_cols(j: dict) -> list[str]:
    tables = [[x["data"].strip() for x in v] for v in j["data"]["structure"].values()]
    cols = [""]
    for t in tables:
        cols = [f"{c}|{x}" if c else x for c in cols for x in t]
    return cols


def cpx_series(name: str, wanted: dict[str, str], since: str = "2010M01") -> dict:
    j = cpx(name)
    cols = cpx_cols(j)
    idx = {}
    for k, label in wanted.items():
        hits = [i for i, c in enumerate(cols) if c == label]
        if not hits:
            raise RuntimeError(f"{name}: column {label!r} not found; have {cols[:10]}")
        idx[k] = hits[0] + 1
    out: dict = defaultdict(dict)
    for row in j["data"]["dataSets"]:
        if row[0] < since:
            continue
        ym = row[0].replace("M", "-")
        for k, i in idx.items():
            out[k][ym] = num(row[i])
    return out


def cbc_loans() -> dict:
    s = cpx_series("EF99M01", {"mortgage": "消費者貸款-購置住宅貸款|原始值",
                               "mortgage_yoy": "消費者貸款-購置住宅貸款|年增率",
                               "construction": "建築貸款|原始值",
                               "construction_yoy": "建築貸款|年增率"})
    # 百萬元 -> 億元
    for k in ("mortgage", "construction"):
        s[k] = {ym: round(v / 100, 1) if v is not None else None for ym, v in s[k].items()}
    return s


def cbc_bond() -> dict:
    try:
        return cpx_series("EG43M01", {"gov10y": "政府公債-10年期"})
    except Exception as e:  # noqa: BLE001
        ERRORS.append(f"cbc bond: {e}")
        return {}


def cbc_five_banks() -> dict:
    """五大銀行新承做購屋貸款 金額(億元) / 利率 — from the latest monthly press-release table."""
    import openpyxl
    rel = None
    for u in ("https://www.cbc.gov.tw/tw/lp-302-1.html",
              "https://www.cbc.gov.tw/tw/sp-search-1.html?query=五大銀行新承做"):
        try:
            r = get(u, timeout=90, tries=2)
            r.encoding = "utf-8"
        except Exception:  # noqa: BLE001
            continue
        hits = re.findall(r'href="(/tw/cp-302-[^"]+)"[^>]*title="[^"]*五大銀行新承做放款平均利率', r.text)
        if hits:
            rel = hits[0]
            break
    rel = rel or "/tw/cp-302-194209-e9729-1.html"  # last known (115年10月) as a fallback
    page = get("https://www.cbc.gov.tw" + rel, timeout=90)
    page.encoding = "utf-8"
    links = re.findall(r'href="([^"]*dl-[^"]*)"[^>]*>\s*(XLSX?|ODS)\s*<', page.text, re.I)
    if not links:
        raise RuntimeError("five-bank xlsx link not found")
    u = links[0][0]
    u = u if u.startswith("http") else "https://www.cbc.gov.tw" + u
    wb = openpyxl.load_workbook(io.BytesIO(get(u).content), data_only=True)
    ws = wb.active
    amt, rate, avg = {}, {}, {}
    year = None
    for r in ws.iter_rows(values_only=True):
        lab = str(r[0] or "").strip()
        mm = re.fullmatch(r"(\d{2,3})\s+(\d{1,2})", lab)
        if mm:
            year, mon = int(mm.group(1)) + 1911, int(mm.group(2))
        elif re.fullmatch(r"\d{1,2}", lab) and year:
            mon = int(lab)
        else:
            continue
        ym = f"{year}-{mon:02d}"
        a, rt = num(r[1]), num(r[2])
        if a is not None:
            amt[ym] = round(a / 100, 1)  # 百萬元 -> 億元
        if rt is not None:
            rate[ym] = round(rt, 3)
        if num(r[10]) is not None:
            avg[ym] = round(num(r[10]), 3)
    return {"amount": amt, "rate": rate, "all_rate": avg}


# ───────────────────────────── TWSE 建材營造類指數 ─────────────────────────────

def twse_construction(prev: dict | None) -> dict:
    """Month-end close of 建材營造類指數 (+ 加權指數 for relative strength)."""
    out = dict(prev or {})
    start = dt.date(2015, 1, 1)
    months = []
    d = start
    while d <= TODAY:
        months.append(d.strftime("%Y-%m"))
        d = (d.replace(day=28) + dt.timedelta(days=5)).replace(day=1)
    cur = TODAY.strftime("%Y-%m")
    for ym in months:
        if ym in out and ym != cur and out[ym].get("final"):
            continue
        y, m = map(int, ym.split("-"))
        end = (dt.date(y, m, 28) + dt.timedelta(days=5)).replace(day=1) - dt.timedelta(days=1)
        if end > TODAY:
            end = TODAY
        day = end
        got = None
        for _ in range(8):
            if day.weekday() < 5:
                try:
                    j = get(f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={day:%Y%m%d}"
                            f"&type=IND&response=json", timeout=30).json()
                except Exception:  # noqa: BLE001
                    j = {}
                    time.sleep(5)
                if j.get("stat") == "OK":
                    ci = ti = None
                    for t in j.get("tables", []):
                        for row in t.get("data", []):
                            if row[0] == "建材營造類指數":
                                ci = num(row[1])
                            if row[0] == "發行量加權股價指數":
                                ti = num(row[1])
                    if ci:
                        got = {"date": day.isoformat(), "idx": ci, "taiex": ti,
                               "final": ym != cur or end < TODAY}
                time.sleep(3.2)
                if got:
                    break
            day -= dt.timedelta(days=1)
        if got:
            out[ym] = got
            log(f"  twse {ym}: {got['idx']}")
    return dict(sorted(out.items()))


# ───────────────────────────── 臺北市住宅價格指數 ─────────────────────────────

def taipei_index() -> dict:
    url = ("https://data.taipei/api/dataset/ce4ea2c6-6334-44f8-945a-5705492b187d/resource/"
           "02c7bb70-2113-4daf-81d3-5c14b9ae26df/download")
    r = get(url)
    txt = r.content.decode("utf-8-sig", "replace")
    if "�" in txt[:500]:
        txt = r.content.decode("big5", "replace")
    rows = list(csv.reader(io.StringIO(txt)))
    h = rows[0]
    out: dict = defaultdict(dict)
    i_cat = next(i for i, c in enumerate(h) if "類別" in c)
    i_per = next(i for i, c in enumerate(h) if "期" in c and "指數" not in c)
    i_idx = next(i for i, c in enumerate(h) if "指數" in c and "變動" not in c and "類別" not in c)
    i_up = next((i for i, c in enumerate(h) if "單價" in c), None)
    for r_ in rows[1:]:
        if len(r_) <= i_idx:
            continue
        p = r_[i_per].strip()
        m = re.match(r"(\d{2,3})\D*(\d{1,2})", p)
        if not m:
            continue
        ym = f"{int(m.group(1)) + 1911}-{int(m.group(2)):02d}"
        out[r_[i_cat].strip()][ym] = {"idx": num(r_[i_idx]), "unit": num(r_[i_up]) if i_up is not None else None}
    return {k: dict(sorted(v.items())) for k, v in out.items()}


# ───────────────────────────── main ─────────────────────────────

def step(name: str, fn, *a, fallback=None):
    t0 = time.time()
    try:
        v = fn(*a)
        log(f"{name}: ok ({time.time() - t0:.0f}s)")
        return v
    except Exception as e:  # noqa: BLE001
        ERRORS.append(f"{name}: {e}")
        log(f"{name}: FAILED {e}")
        return fallback


def main() -> int:
    DATA.mkdir(exist_ok=True)
    prev = json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}
    out: dict = {"generated": dt.datetime.now().isoformat(timespec="seconds")}
    if "--no-lvr" in sys.argv and prev.get("lvr"):
        out["lvr"] = prev["lvr"]
    else:
        recs_meta = step("實價登錄", lvr_update, fallback=None)
        out["lvr"] = lvr_aggregate(*recs_meta) if recs_meta else prev.get("lvr")
    out["building"] = step("建物登記", moi_building, prev.get("building"), fallback=prev.get("building"))
    out["permits_build"] = step("建造執照", moi_permits, "c0850101", prev.get("permits_build"),
                                fallback=prev.get("permits_build"))
    out["permits_use"] = step("使用執照", moi_permits, "c0850201", prev.get("permits_use"),
                              fallback=prev.get("permits_use"))
    out["land_index"] = step("都市地價指數", moi_land_index, fallback=prev.get("land_index"))
    out["loans"] = step("房貸/建築貸款", cbc_loans, fallback=prev.get("loans"))
    out["five_banks"] = step("五大銀行房貸", cbc_five_banks, fallback=prev.get("five_banks"))
    out["bond"] = step("公債殖利率", cbc_bond, fallback=prev.get("bond"))
    out["taipei_index"] = step("臺北市住宅價格指數", taipei_index, fallback=prev.get("taipei_index"))
    out["twse"] = step("建材營造類指數", twse_construction, prev.get("twse"), fallback=prev.get("twse"))
    out["errors"] = ERRORS
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), "utf-8")
    log(f"wrote {OUT} ({OUT.stat().st_size / 1e6:.1f} MB); errors: {len(ERRORS)}")
    for e in ERRORS:
        log(f"  ! {e}")
    return 1 if any(k in " ".join(ERRORS) for k in ("建物登記", "實價登錄:")) else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
