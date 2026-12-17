import multiprocessing

from shotcheck.core.config import Settings
from shotcheck.core.runtime import run_backend


def main() -> None:
    multiprocessing.freeze_support()
    run_backend(Settings())


if __name__ == "__main__":
    main()
