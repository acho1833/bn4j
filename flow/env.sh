# Source in Git Bash if the NVM pnpm shim cannot find pnpm.
if [[ -x "$HOME/AppData/Local/pnpm/bin/pnpm" ]]; then
  export PATH="$HOME/AppData/Local/pnpm/bin:$PATH"
fi
export RAYON_NUM_THREADS=1
export GOMAXPROCS=1
