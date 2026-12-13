"""Build a native, self-contained backend using the uv-managed environment."""
from pathlib import Path
import subprocess
import sys

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]

icons = ROOT / "frontend" / "build"
icons.mkdir(parents=True, exist_ok=True)
with Image.open(ROOT / "frontend" / "public" / "spatialbridge-logo.png") as logo:
    icon = logo.convert("RGBA").resize((1024, 1024), Image.Resampling.LANCZOS)
    icon.save(icons / "icon.icns", format="ICNS")
    icon.save(icons / "icon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])

subprocess.run(
    [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--clean", "--onedir", "--console",
        "--name", "spatialbridge-backend",
        "--distpath", str(ROOT / "frontend" / "backend-dist"),
        "--workpath", str(ROOT / "build" / "pyinstaller"),
        "--specpath", str(ROOT / "build"),
        "--paths", str(ROOT / "backend"),
        "--add-data", f"{ROOT / 'backend/spatialbridge/mis_sequence.py'}:spatialbridge",
        "--collect-all", "imagecodecs",
        "--collect-all", "tifffile",
        "--collect-all", "h5py",
        "--collect-submodules", "uvicorn",
        "--hidden-import", "PIL.TiffImagePlugin",
        str(ROOT / "scripts" / "desktop-entry.py"),
    ],
    cwd=ROOT,
    check=True,
)
