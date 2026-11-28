#!/system/bin/sh
# start-panel.sh 在 magpie 的 mount namespace 里拉起侧边页面板（4392）。
#
# # 为什么要这个脚本
#
# 面板后端不是 magpie 的子进程，是一个独立的 node 进程 —— 它得在
# Termux 的 mount namespace 里跑（才有 node 和 /data/data/com.termux 路径）。
# 每次升级代码后如果只 `cp` 覆盖文件，**旧进程仍在跑旧代码**；
# 而如果它因为任何原因退出，面板就是 502「the plugin's service isn't answering」。
#
# 这个脚本做三件事：杀掉旧实例 → 在没有 node 的环境里用 nsenter 进去 → 后台起。
#
# 用法：sh /sdcard/M/loomywork/scripts/start-panel.sh
#      sh /sdcard/M/loomywork/scripts/start-panel.sh --restart

set -u

APP=/data/data/com.termux/files/home/.loomywork
PORT=4392

# magpie 的 pid 会变（它自己会重启），每次都重新找。
MAGPIE_PID=$(ss -ltnp 2>/dev/null | grep ':3430' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)

if [ -z "${MAGPIE_PID:-}" ]; then
  echo "[start-panel] 找不到 magpie（3430 没在监听），无法进入它的 namespace"
  exit 1
fi

echo "[start-panel] magpie pid=$MAGPIE_PID"

# 旧实例先停：否则新进程 EADDRINUSE，而 EADDRINUSE 时的报错
# 会被前端表现成「连不上本机服务」，跟「整个服务没起」一模一样。
OLD=$(ss -ltnp 2>/dev/null | grep ":$PORT" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
if [ -n "${OLD:-}" ]; then
  echo "[start-panel] 停掉旧实例 pid=$OLD"
  kill "$OLD" 2>/dev/null
  i=0
  while [ $i -lt 20 ] && ss -ltn 2>/dev/null | grep -q ":$PORT"; do
    sleep 0.25
    i=$((i + 1))
  done
  if ss -ltn 2>/dev/null | grep -q ":$PORT"; then
    echo "[start-panel] 旧实例没退出，强杀"
    kill -9 "$OLD" 2>/dev/null
    sleep 1
  fi
fi

nsenter -t "$MAGPIE_PID" -m -- /system/bin/sh -c "
  export LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib
  cd $APP || exit 1
  setsid node server.mjs >> server.log 2>&1 < /dev/null &
  echo \"[start-panel] 已拉起 pid=\$!\"
"

sleep 3

if ss -ltn 2>/dev/null | grep -q ":$PORT"; then
  echo "[start-panel] 4392 正在监听"
  curl -s --max-time 6 "http://127.0.0.1:$PORT/api/health" | head -c 200
  echo
else
  echo "[start-panel] 4392 没起来，看最后 20 行日志："
  tail -20 "$APP/server.log" 2>/dev/null
  exit 1
fi