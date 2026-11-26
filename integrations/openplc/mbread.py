#!/usr/bin/env python3
"""Modbus TCP で保持レジスタを読む（依存なし）。使い方：mbread.py <開始番地> <個数> [ポート]"""
import socket, struct, sys
addr, cnt = int(sys.argv[1]), int(sys.argv[2])
port = int(sys.argv[3]) if len(sys.argv) > 3 else 1502
s = socket.create_connection(("127.0.0.1", port), timeout=3)
s.sendall(struct.pack(">HHHBBHH", 1, 0, 6, 1, 3, addr, cnt))
h = s.recv(9)
_, _, _, _, fc, n = struct.unpack(">HHHBBB", h)
if fc & 0x80: sys.exit(f"例外コード {n}")
data = s.recv(n)
print(" ".join(str(v) for v in struct.unpack(f">{cnt}H", data)))
