from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, copy_metadata

root = Path(SPECPATH).parent
datas = collect_data_files("open_clip") + collect_data_files("timm", include_py_files=True)
for distribution in ("open_clip_torch", "timm", "huggingface_hub", "safetensors", "torch", "torchvision", "rawpy", "pillow_heif"):
    datas += copy_metadata(distribution)

a = Analysis(
    [str(root / "scripts" / "backend_entry.py")],
    pathex=[str(root / "apps" / "backend")],
    binaries=(collect_dynamic_libs("torchvision", search_patterns=["*.so", "*.dylib"])
              + collect_dynamic_libs("rawpy", search_patterns=["*.so", "*.dylib"])
              + collect_dynamic_libs("pillow_heif", search_patterns=["*.so", "*.dylib"])), datas=datas,
    hiddenimports=["rawpy", "rawpy._rawpy", "pillow_heif", "_pillow_heif", "uvicorn.logging", "uvicorn.loops.auto", "uvicorn.protocols.http.h11_impl", "uvicorn.lifespan.on"],
    excludes=["pytest", "tkinter", "IPython", "matplotlib", "pandas", "tensorboard", "onnx", "onnxruntime"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="shotcheck-backend",
          debug=False, bootloader_ignore_signals=False, strip=False, upx=False,
          console=True, argv_emulation=False, target_arch="arm64", codesign_identity=None)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="shotcheck-backend")
