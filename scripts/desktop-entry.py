"""PyInstaller entry point; keep the package's relative imports intact."""
import multiprocessing
import sys

from spatialbridge.desktop import main


def self_test() -> None:
    import io
    from pathlib import Path
    import tempfile

    import cv2
    import h5py
    import imagecodecs
    import numpy as np
    from PIL import Image
    import tifffile

    pixels = np.arange(256, dtype=np.uint8).reshape(16, 16)
    assert cv2.resize(pixels, (8, 8)).shape == (8, 8)
    for codec in ("deflate", "lzw", "zstd"):
        encoded = io.BytesIO()
        tifffile.imwrite(encoded, pixels, compression=codec)
        encoded.seek(0)
        assert np.array_equal(tifffile.imread(encoded), pixels)
    assert imagecodecs.jpeg_decode(imagecodecs.jpeg_encode(pixels)).shape == pixels.shape
    png = io.BytesIO()
    Image.fromarray(pixels).save(png, format="PNG")
    png.seek(0)
    with Image.open(png) as image:
        assert image.size == (16, 16)
    with tempfile.TemporaryDirectory() as directory:
        with h5py.File(Path(directory) / "synthetic.h5", "w") as file:
            file.create_dataset("data", data=pixels, compression="gzip")
        with h5py.File(Path(directory) / "synthetic.h5", "r") as file:
            assert np.array_equal(file["data"][:], pixels)
    print("Frozen native libraries passed: OpenCV, Pillow, TIFF codecs, HDF5")


if __name__ == "__main__":
    multiprocessing.freeze_support()
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    else:
        main()
