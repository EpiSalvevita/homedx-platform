# shellcheck shell=bash
# Shared helpers for backup.sh / restore.sh / restore-test.sh. Source, do not execute.

# load_env VAR...  : for each VAR not already set in the environment, read it from deploy/prod/.env
# (last assignment wins, only a matching pair of quotes stripped, inline ' # comment' after unquoted or quoted values removed). Never exports anything else.
load_env() {
  local envfile="$PROD_DIR/.env" v line val
  [[ -f "$envfile" ]] || return 0
  for v in "$@"; do
    if [[ -z "${!v:-}" ]]; then
      line="$(grep -E "^$v=" "$envfile" | tail -n1 || true)"
      [[ -n "$line" ]] || continue
      val="${line#*=}"
      if [[ "$val" =~ ^\"([^\"]*)\"([[:space:]]*#.*)?[[:space:]]*$ ]]; then val="${BASH_REMATCH[1]}"
      elif [[ "$val" =~ ^\'([^\']*)\'([[:space:]]*#.*)?[[:space:]]*$ ]]; then val="${BASH_REMATCH[1]}"
      else
        val="${val%%[[:space:]]#*}"            # unquoted: strip an inline " # comment"
        val="${val%"${val##*[![:space:]]}"}"   # and trailing whitespace
      fi
      export "$v=$val"
    fi
  done
}
