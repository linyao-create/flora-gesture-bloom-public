#!/bin/zsh
cd -- "$(dirname -- "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo '未找到 Python 3，请先安装 Python 3。'
  read 'reply?按回车关闭窗口。'
  exit 1
fi
python3 serve.py --open-browser
status=$?
if [ "$status" -ne 0 ]; then
  read 'reply?启动失败，按回车关闭窗口。'
fi
