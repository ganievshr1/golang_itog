"""Обновить спецификацию в локальном Swagger UI."""

from pathlib import Path
from shutil import copymode
from tempfile import NamedTemporaryFile
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "tools" / "Finance-Swagger-CSV.zip"
SPEC = ROOT / "docs" / "openapi.yaml"
ENTRY = "assets/openapi.yaml"


def sync():
    spec = SPEC.read_bytes()

    with ZipFile(BUNDLE) as src:
        if src.read(ENTRY) == spec:
            print("Swagger уже использует актуальный OpenAPI.")
            return

        with NamedTemporaryFile(
            dir=BUNDLE.parent,
            suffix=".zip",
            delete=False,
        ) as tmp:
            dest = Path(tmp.name)

        try:
            with ZipFile(dest, "w") as out:
                for info in src.infolist():
                    data = spec if info.filename == ENTRY else src.read(info)
                    out.writestr(info, data)

            with ZipFile(dest) as out:
                if out.testzip() or out.read(ENTRY) != spec:
                    raise RuntimeError("Не удалось проверить архив Swagger")

            copymode(BUNDLE, dest)

        except BaseException:
            dest.unlink(missing_ok=True)
            raise

    try:
        dest.replace(BUNDLE)
    finally:
        dest.unlink(missing_ok=True)

    print("Swagger обновлён. Перезапустите его, если он уже открыт.")


if __name__ == "__main__":
    sync()