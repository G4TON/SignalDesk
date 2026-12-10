"""Build Vite React frontend assets into frontend/dist when Node/npm is available on Vercel."""

import shutil
import subprocess
from pathlib import Path


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    frontend_dir = root / "frontend"
    npm_bin = shutil.which("npm")
    if not npm_bin or not (frontend_dir / "package.json").exists():
        print("Skipping frontend build: npm or frontend/package.json not found.")
        return 0

    install_cmd = [npm_bin, "ci" if (frontend_dir / "package-lock.json").exists() else "install"]
    print(f"Installing frontend dependencies in {frontend_dir}...")
    subprocess.run(install_cmd, cwd=frontend_dir, check=True)  # noqa: S603
    print("Building frontend assets...")
    subprocess.run([npm_bin, "run", "build"], cwd=frontend_dir, check=True)  # noqa: S603
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
