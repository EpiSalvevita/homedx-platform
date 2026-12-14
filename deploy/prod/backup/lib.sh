# shellcheck shell=bash
# Shared helpers for backup.sh / restore.sh / restore-test.sh. Source, do not execute.

# load_env VAR...  : for each VAR not already set in the environment, read it from deploy/prod/.env
# (last assignment wins, one pair of surrounding quotes stripped). Never exports anything else.
load_env() {
  local envfile="$PROD_DIR/.env" v line val
  [[ -f "$envfile" ]] || return 0
  for v in "$@"; do
    if [[ -z "${!v:-}" ]]; then
      line="$(grep -E "^$v=" "$envfile" | tail -n1 || true)"
      [[ -n "$line" ]] || continue
      val="${line#*=}"
      val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
      export "$v=$val"
    fi
  done
}
