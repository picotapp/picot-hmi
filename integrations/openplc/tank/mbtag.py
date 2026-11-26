#!/usr/bin/env python3
"""タンクのデモの値を番地の表（tank-blocks.json）で読む・受付箱に書く（Modbus TCP、依存なし）。
  読む：mbtag.py LT-101.PV LIC-101.MV ...
  受付箱：mbtag.py --req <宛先の番号> <項目> <値> [書いた人 1]
  筋書き：mbtag.py --scenario <0〜3>（bit0 加熱・bit1 LT-101 の故障）
"""
import json, os, socket, struct, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
MAP = json.load(open(os.path.join(HERE, "../../../projects/tank/node-red/tank-blocks.json")))
ROWS = {(r["tag"], r["field"]): r for r in MAP["rows"]}
PORT = 1502
_tid = 0

def call(pdu):
    global _tid
    _tid += 1
    s = socket.create_connection(("127.0.0.1", PORT), timeout=3)
    s.sendall(struct.pack(">HHHB", _tid, 0, len(pdu) + 1, 1) + pdu)
    h = s.recv(7)
    n = struct.unpack(">HHHB", h)[2] - 1
    body = b""
    while len(body) < n:
        body += s.recv(n - len(body))
    if body[0] & 0x80:
        sys.exit(f"例外コード {body[1]}")
    return body

def read(addr, cnt):
    b = call(struct.pack(">BHH", 3, addr, cnt))
    return list(struct.unpack(f">{cnt}H", b[2:2 + 2 * cnt]))

def write(addr, words):
    call(struct.pack(">BHHB", 16, addr, len(words), 2 * len(words)) + struct.pack(f">{len(words)}H", *words))

def value(tag, field):
    r = ROWS[(tag, field)]
    if r["ref"].startswith("%MW"):
        v = read(r["modbus"], 1)[0]
        return v - 65536 if r["type"] == "INT" and v > 32767 else v
    hi, lo = read(r["modbus"], 2)
    raw = struct.pack(">HH", hi, lo)
    return round(struct.unpack(">f", raw)[0], 3) if r["type"] == "REAL" else struct.unpack(">i", raw)[0]

if sys.argv[1] == "--req":
    tag, item, val = int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4])
    writer = int(sys.argv[5]) if len(sys.argv) > 5 else 1
    seq = (value("$system", "BoxAck") % 32767) + 1
    hi, lo = struct.unpack(">HH", struct.pack(">f", val))
    write(ROWS[("$system", "BoxValue")]["modbus"], [hi, lo])  # 値を先に
    write(ROWS[("$system", "BoxTag")]["modbus"], [tag, item, writer, 0, seq])  # Tag・Item・Writer・予備・Seq を 1 回で（Seq が最後）
    for _ in range(30):
        time.sleep(0.1)
        if value("$system", "BoxAck") == seq:
            print(f"受付箱 seq {seq} → 結果 {value('$system', 'BoxResult')}")
            break
    else:
        print("返事が無い（2 秒より長い）")
elif sys.argv[1] == "--scenario":
    write(ROWS[("$system", "Scenario")]["modbus"], [int(sys.argv[2])])
else:
    print("  ".join(f"{a}={value(*a.split('.', 1))}" for a in sys.argv[1:]))
