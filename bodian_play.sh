#!/bin/bash
# 一键播放入口：bodian_play "搜索关键词" [quality]
# 自动把 plink 传来的 GBK 中文转成 UTF-8（本地终端的合法 UTF-8 不受影响）

Q="$1"
QUALITY="${2:-high}"

# 若含 surrogate 字节（plink GBK 传参特征），用 iconv 从 GBK 转 UTF-8
if printf '%s' "$Q" | LC_ALL=C grep -qP '[\x80-\xff]'; then
  # 先判断是否已是合法 UTF-8：合法则不动，否则按 GBK 转
  if ! printf '%s' "$Q" | iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1; then
    Q=$(printf '%s' "$Q" | iconv -f GBK -t UTF-8 2>/dev/null || printf '%s' "$Q")
  fi
fi

exec /opt/node24/bin/node /usr/local/bin/bodian_play.js "$Q" "$QUALITY"
