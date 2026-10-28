fails=0
pass() { echo "ok   $*"; }
miss() { echo "FAIL $*"; fails=$((fails + 1)); }
check() {
  local label=$1; shift
  if "$@"; then pass "$label"; else miss "$label"; fi
}
equals() { [ "$1" = "$2" ] || { echo "     got '$1', want '$2'"; return 1; }; }
finish_checks() {
  if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed"; exit 1; fi
  echo "all checks passed"
}
