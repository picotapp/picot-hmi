#!/usr/bin/env python3
"""Modbus TCP で保持レジスタに 1 個書く（FC6、依存なし）。使い方：mbwrite.py <番地> <値（-32768〜65535）> [ポート]"""
import socket, struct, sys
addr, val = int(sys.argv[1]), int(sys.argv[2]) & 0xFFFF
port = int(sys.argv[3]) if len(sys.argv) > 3 else 1502
s = socket.create_connection(("127.0.0.1", port), timeout=3)
s.sendall(struct.pack(">HHHBBHH", 1, 0, 6, 1, 6, addr, val))
r = s.recv(12)
if r[7] & 0x80: sys.exit(f"例外コード {r[8]}")
