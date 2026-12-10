#!/usr/bin/env python3
"""噜噜客厅 (groups P1) end-to-end on the Mac: three offscreen instances in ONE group, on the local Node relay
(relay/node, 127.0.0.1, SQLite file) or on tools/fake_firebase.py (self-hosted Firebase stand-in).

    python3 tools/e2e_groups_mac.py relay    [--shots DIR]
    python3 tools/e2e_groups_mac.py firebase [--shots DIR]

Instances: `.build/debug/LuluPet --offscreen --demo-hooks --profile tmp-grp-<x> --group-control FILE` (sound off,
autoHideFullscreen=false, no pair config). Never touches /Applications/LuluPet.app, com.lulupet.app or the default
profile. Everything (processes, servers, profiles, defaults domains) is removed on exit.
"""
import base64, hashlib, hmac, json, os, shutil, signal, sqlite3, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, ".build/debug/LuluPet")
PROFILES = ["tmp-grp-a", "tmp-grp-b", "tmp-grp-c"]
DEV2 = "tmp-grp-d"   # a second Mac of 阿梅 (same member)
ALL = PROFILES + [DEV2]
RELAY_PORT, FAKE_PORT = 18791, 18793
SUPPORT = os.path.expanduser("~/Library/Application Support/LuluPet")

backend = sys.argv[1] if len(sys.argv) > 1 else "relay"
shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
work = tempfile.mkdtemp(prefix="lulu-grp-")
procs, server = {}, None
results = []


def ok(cond, name):
    results.append((bool(cond), name))
    print(("PASS " if cond else "FAIL ") + name, flush=True)
    return cond


def cleanup(*_):
    for p in list(procs.values()) + ([server] if server else []):
        try: p.send_signal(signal.SIGTERM)
        except Exception: pass
    time.sleep(1)
    for p in list(procs.values()) + ([server] if server else []):
        try: p.kill()
        except Exception: pass
    for prof in ALL:
        subprocess.run(["defaults", "delete", "lulupet." + prof], capture_output=True)
        try: os.remove(os.path.expanduser(f"~/Library/Preferences/lulupet.{prof}.plist"))
        except FileNotFoundError: pass
        shutil.rmtree(os.path.join(SUPPORT, prof), ignore_errors=True)
        for f in os.listdir(os.path.expanduser("~/Library/Logs/LuluPet")) if os.path.isdir(os.path.expanduser("~/Library/Logs/LuluPet")) else []:
            if prof in f:
                try: os.remove(os.path.join(os.path.expanduser("~/Library/Logs/LuluPet"), f))
                except OSError: pass


signal.signal(signal.SIGINT, lambda *a: (cleanup(), sys.exit(1)))

# --- backend ---
if backend == "relay":
    db = os.path.join(work, "relay.sqlite")
    server = subprocess.Popen(["node", os.path.join(ROOT, "relay/node/server.mjs"), "--port", str(RELAY_PORT), "--host", "127.0.0.1", "--db", db],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base_url = f"http://127.0.0.1:{RELAY_PORT}"
    server_kind, db_arg = "hosted", "-"
else:
    server = subprocess.Popen([sys.executable, os.path.join(ROOT, "tools/fake_firebase.py"), "--port", str(FAKE_PORT)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base_url = f"http://127.0.0.1:{FAKE_PORT}"
    server_kind, db_arg = "firebase", base_url
time.sleep(1.5)

# --- instances ---
ctl = {}
for prof in ALL:
    d = "lulupet." + prof
    subprocess.run(["defaults", "write", d, "soundEnabled", "-bool", "false"])
    subprocess.run(["defaults", "write", d, "autoHideFullscreen", "-bool", "false"])
    subprocess.run(["defaults", "write", d, "bgmEnabled", "-bool", "false"])
    path = os.path.join(work, prof + ".ctl")
    open(path, "w").close()
    ctl[prof] = path
    args = [BIN, "--profile", prof, "--offscreen", "--demo-hooks", "--group-control", path, "--group-heartbeat", "4", "--group-no-wander", "--fake-idle", "3"]
    if backend == "relay": args += ["--relay-url", base_url]
    env = dict(os.environ, LULU_RESOURCES=os.path.join(ROOT, "Resources"))
    procs[prof] = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=open(os.path.join(work, prof + ".log"), "w"), env=env, cwd=ROOT)
time.sleep(4)

seen = {p: 0 for p in ALL}


def cmd(prof, line, timeout=20):
    """Appends a command and waits for its answer line in <ctl>.out."""
    with open(ctl[prof], "a") as f: f.write(line + "\n")
    name = line.split(" ")[0]
    out = ctl[prof] + ".out"
    t0 = time.time()
    while time.time() - t0 < timeout:
        if os.path.exists(out):
            lines = open(out).read().splitlines()
            for i in range(seen[prof], len(lines)):
                o = json.loads(lines[i])
                if o.get("cmd") == name:
                    seen[prof] = i + 1
                    return o
        time.sleep(0.1)
    return {"ok": False, "error": "timeout " + line}


def state(prof): return cmd(prof, "state").get("state", {})


def wait(pred, timeout=25, step=0.5):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if pred(): return True
        except Exception: pass
        time.sleep(step)
    return False


A, B, C = PROFILES
try:
    r = cmd(A, f"create {server_kind} {db_arg} 小王 lulu 0 周五开黑小分队")
    ok(r.get("ok") and r.get("code", "").startswith("G1-") and r.get("slot") == "m1", f"[{backend}] create → G1 code, slot m1 ({r.get('error', '')})")
    code = r.get("code", "")
    rb = cmd(B, f"join {code} {server_kind} {db_arg} 阿梅 lumei 2")
    rc = cmd(C, f"join {code} {server_kind} {db_arg} 可可 lumei 4")
    ok(rb.get("slot") == "m2" and rc.get("slot") == "m3", f"[{backend}] join ×2 → m2, m3 ({rb.get('error', '')}{rc.get('error', '')})")
    for p in PROFILES: cmd(p, "open")
    ok(wait(lambda: all(len(state(p).get("online", [])) == 3 for p in PROFILES)), f"[{backend}] presence: every instance sees 3 online")
    ok(all(state(p).get("members") == {"m1": "小王", "m2": "阿梅", "m3": "可可"} for p in PROFILES), f"[{backend}] members (nicks decrypted) on all three")
    ok(wait(lambda: all(set(state(p).get("shown", {}).keys()) == {"m1", "m2", "m3"} for p in PROFILES)), f"[{backend}] three pets in every 客厅")
    # A second Mac of 阿梅 joins as the same member: no new slot, one pet, only the device with the newest input writes.
    rd = cmd(DEV2, f"rejoin {code} {server_kind} {db_arg} m2")
    cmd(DEV2, "open")
    ok(rd.get("slot") == "m2", f"[{backend}] second device joins as the same member (m2) ({rd.get('error', '')})")
    time.sleep(6)
    sd, sb = state(DEV2), state(B)
    ok(set(sd.get("members", {})) == {"m1", "m2", "m3"} and set(state(A).get("members", {})) == {"m1", "m2", "m3"}
       and set(sd.get("shown", {})) == {"m1", "m2", "m3"}, f"[{backend}] still 3 members and 3 pets with the second device")
    ok(sb.get("active") is True and sd.get("active") is False, f"[{backend}] one writer per member: 阿梅's first Mac writes, the second yields")
    if shots:
        time.sleep(2.5)
        cmd(A, f"snapshot {shots}/lounge-3-members.png")
        cmd(B, "settings")
        time.sleep(1)
        cmd(B, f"snapshot {shots}/settings-group.png settings")

    # Room positions converge (drag ≤ 2 Hz + final sample)
    for who, slot, x in [(A, "m1", 0.72), (DEV2, "m2", 0.3), (B, "m2", 0.18)]:
        cmd(who, f"drag {x} 1.5 15")
        time.sleep(1.6 + 1.0)   # drag + 1 s
        xs = {p: state(p).get("shown", {}).get(slot) for p in ALL}
        ok(all(v is not None and abs(v - x) < 0.02 for v in xs.values()), f"[{backend}] drag {slot} on {who} → {x}: same position everywhere within ~1 s after the drop {xs}")
        if slot == "m2":
            other = B if who == DEV2 else DEV2
            ok(state(who).get("active") is True and state(other).get("active") is False, f"[{backend}] dragging on {who} makes it 阿梅's writing device")

    # Messages
    cmd(A, "text all 今晚开黑吗？🎮")
    ok(wait(lambda: all("m1" in state(p).get("bubbles", []) for p in PROFILES), timeout=4, step=0.2), f"[{backend}] the text bubbles over 小王's pet in every 客厅")
    if shots: cmd(B, f"snapshot {shots}/lounge-bubble.png")
    cmd(B, "text m3 可可你来不来")
    cmd(C, "sticker all hi")
    cmd(C, "sticker all hug")   # intimate: never sent in a group (friend mode)
    ok(wait(lambda: all({"今晚开黑吗？🎮", "可可你来不来", "hi"} <= {m["text"] for m in state(p).get("log", [])} for p in PROFILES)),
       f"[{backend}] text to 大家 / @one / sticker reach everyone")
    ok(not any(m["text"] == "hug" for m in state(A).get("log", [])), f"[{backend}] an intimate sticker is not sent to a group")
    sc = state(C)
    at = [m for m in sc.get("log", []) if m["text"] == "可可你来不来"]
    ok(at and at[0]["to"] == "m3" and sc.get("atMe") is True and not state(A).get("atMe") and not state(B).get("atMe"),
       f"[{backend}] @可可: visible to all, only 可可 is called (atMe)")
    cmd(B, "poke m1")
    ok(wait(lambda: any(m["kind"] == "poke" and m["to"] == "m1" for m in state(A)["log"]) and state(A).get("atMe") is True),
       f"[{backend}] poke @小王 arrives and calls 小王")
    ok("@阿梅" not in "".join(state(A).get("logLines", [])) and any("@可可" in l for l in state(A).get("logLines", [])), f"[{backend}] the log shows @nick")

    # 开黑集合
    cmd(A, "gather")
    ok(wait(lambda: all(state(p).get("gather", {}).get("from") == "m1" for p in PROFILES)), f"[{backend}] gather reaches everyone")
    ok(state(B).get("banner", "").startswith("小王喊大家开黑"), f"[{backend}] banner 「小王喊大家开黑！」")
    cmd(B, "reply in")
    cmd(C, "reply later")
    ok(wait(lambda: all(state(p).get("gather", {}).get("coming") == ["m1", "m2"] and state(p)["gather"]["answers"].get("m3") == "later" for p in PROFILES)),
       f"[{backend}] replies: 来了 = 小王 + 阿梅, 可可 等5分钟")
    time.sleep(3)
    sa = state(A)
    mids = sa.get("shown", {})
    ok(abs(mids.get("m1", 9) - mids.get("m2", 9)) < 0.25 and 0.25 < mids.get("m1", 0) < 0.6, f"[{backend}] 来了的 pets walk to the middle {mids}")
    ok("✓" in sa.get("nicks", {}).get("m2", "") and "✓" not in sa.get("nicks", {}).get("m3", ""), f"[{backend}] ✓ on the pills of those coming")
    ok(all(abs(state(p).get("shown", {}).get("m3", 0.5) - 0.46) > 0.3 for p in PROFILES), f"[{backend}] 可可 (later) makes room in the middle, seen by all")
    if shots: cmd(A, f"snapshot {shots}/lounge-gather.png")
    cmd(C, "collapse")
    cmd(A, "text all 快上线")
    ok(wait(lambda: state(C).get("unread", 0) >= 1 and state(C).get("lounge") == "collapsed"), f"[{backend}] collapsed: the pill counts the new message")
    if shots: cmd(C, f"snapshot {shots}/lounge-pill.png")
    cmd(C, "open")

    # Leave
    r = cmd(C, "leave")
    ok(r.get("ok"), f"[{backend}] leave ({r.get('error', '')})")
    ok(wait(lambda: all(set(state(p).get("members", {})) == {"m1", "m2"} and "m3" not in state(p).get("online", []) for p in (A, B))),
       f"[{backend}] the others see 可可 leave (member + presence gone)")
    ok(any(m["kind"] == "leave" and m["from"] == "m3" for m in state(A)["log"]), f"[{backend}] the leave message comes first and stays")

    # Re-code
    r = cmd(A, "recode")
    new = r.get("code", "")
    ok(r.get("ok") and new.startswith("G1-") and new != code, f"[{backend}] recode → a new code ({r.get('error', '')})")
    ok(wait(lambda: state(B).get("state") == "closed"), f"[{backend}] the old group reads as closed for 阿梅")
    ok(any(m["kind"] == "recode" for m in state(B).get("log", [])), f"[{backend}] the recode line is in the old group's record")
    rb2 = cmd(B, f"join {new} {server_kind} {db_arg} 阿梅 lumei 2")
    ok(rb2.get("slot") == "m2", f"[{backend}] 阿梅 joins the new group")
    rr = cmd(C, f"join {code} {server_kind} {db_arg} 可可 lumei 4")
    ok(not rr.get("ok") and "closed" in rr.get("error", ""), f"[{backend}] the old code cannot be joined any more ({rr.get('error', '')})")

    # What the server holds: no plaintext, no code, no key
    secret = code[3:].replace("-", "")
    salt = b"lulupet-hosted-v1"
    def hkdf(info, n):
        prk = hmac.new(salt, secret.encode(), hashlib.sha256).digest()
        out, t, i = b"", b"", 1
        while len(out) < n:
            t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest(); out += t; i += 1
        return out[:n]
    key = hkdf(b"lulupet/group-e2e/v1", 32)
    needles = [secret, code, key.hex(), base64.b64encode(key).decode(), base64.urlsafe_b64encode(key).decode().rstrip("="),
               "今晚开黑", "可可你来不来", "小王", "阿梅", "可可", "周五开黑", "wave", "lumei", "classic", "gather", "roomOpen", "facing", new[3:].replace("-", "")]
    if backend == "relay":
        con = sqlite3.connect(db)
        dump = "\n".join(con.iterdump())
        con.close()
        for f in ["relay.sqlite-wal"]:
            p = os.path.join(work, f)
            if os.path.exists(p): dump += open(p, "rb").read().decode("latin-1")
        where = "relay SQLite"
    else:
        dump = urllib.request.urlopen(base_url + "/.json").read().decode()
        where = "fake Firebase tree"
    hits = [n for n in needles if n in dump]
    ok(len(dump) > 1000 and not hits, f"[{backend}] {where} ({len(dump)} bytes) holds no plaintext / code / key: hits={hits}")
    ok(all(state(p).get("dropped", 0) == 0 for p in (A, B)), f"[{backend}] no envelope failed to open")

    # 删除我们的群数据 (A, in the new group with 阿梅): 阿梅 sees the group deleted and stops writing (Windows VM run 2:
    # the others stayed "connected" and their heartbeats wrote presence back into the deleted group)
    ok(wait(lambda: "m1" in state(B).get("online", [])), f"[{backend}] 阿梅 sees 小王 in the new group")
    r = cmd(A, "delete")
    ok(r.get("ok") and state(A).get("inGroup") is False, f"[{backend}] delete ({r.get('error', '')})")
    ok(wait(lambda: state(B).get("state", "").startswith("removed") and "删" in state(B).get("state", "")),
       f"[{backend}] 阿梅 sees the group deleted ({state(B).get('state')})")
    cmd(B, "close")
    cmd(B, "open")
    ok("删" in state(B).get("status", ""), f"[{backend}] 阿梅's 客厅 (closed and opened again) says so ({state(B).get('status')})")
    time.sleep(6)
    if backend == "firebase":
        tree = json.loads(urllib.request.urlopen(base_url + "/groups.json").read() or b"null") or {}
        new_rid = [g for g, v in tree.items() if v and "meta" not in v]
        ok(not new_rid, f"[{backend}] nothing written back into the deleted group ({new_rid})")
    r = cmd(B, "leave")
    ok(r.get("ok") and state(B).get("inGroup") is False, f"[{backend}] leaving the deleted group works ({r.get('error', '')})")
finally:
    cleanup()
    shutil.rmtree(work, ignore_errors=True)

fails = [n for good, n in results if not good]
print(f"{len(results) - len(fails)} passed, {len(fails)} failed")
sys.exit(1 if fails else 0)
