#!/system/bin/sh
P=$1
H=/data/data/com.termux/files/home/.cache/magpie/plugin-host/host-64c1c0df0d8d.js
echo "=== host 文件 ==="
ls -l "$H"
echo "=== reload / watch 关键字 ==="
grep -o -E 'reload[A-Za-z]*|watch[A-Za-z]*|invalidate[A-Za-z]*|restart[A-Za-z]*' "$H" | sort | uniq -c | sort -rn | head -20
echo "=== 动态 import ==="
grep -c 'await import(' "$H"
echo "=== 插件目录来源 ==="
grep -o -E 'plugins/node_modules[^"'"'"']{0,40}' "$H" | sort -u | head -10
