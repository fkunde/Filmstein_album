#!/bin/zsh
export PATH="$HOME/.local/bin:$PATH"
echo 'Snapflare · Google Colab 登录'
saved=$(stty -g) || exit 1
trap 'stty "$saved"' EXIT
stty -echo
# Keep stdin attached directly to the official CLI. Only inspect its output.
colab usage 2>&1 | while IFS= read -r line || [[ -n "$line" ]]; do
  case "$line" in
    *https://accounts.google.com/*)
      url="${line#*https://accounts.google.com/}"
      open "https://accounts.google.com/$url" || print -r -- "$line"
      echo '请只使用刚打开的 Google 页面，核对权限后点击授权。'
      echo '点击页面的复制按钮，将新授权码粘贴到这个终端，按一次回车。输入不会显示。'
      ;;
    *'To authorize'*|*'After approving'*) ;;
    *invalid_grant*) echo 'Google 拒绝了此次授权码。请勿重复使用旧码。'; exit 1 ;;
    *) print -r -- "$line" ;;
  esac
done
