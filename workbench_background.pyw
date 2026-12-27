"""Optional no-console entry point for the user-installed Windows task."""
import logging, sys, os, shutil
from logging.handlers import RotatingFileHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent

class LogStream:
    def __init__(self, logger, level):
        self.logger, self.level = logger, level
    def write(self, text):
        # The server only prints fixed startup messages. Avoid logging request data.
        if text.strip():
            self.logger.log(self.level, text.strip() if self.level==logging.INFO else "Runtime stderr (details suppressed for privacy).")
        return len(text)
    def flush(self):
        pass

def main():
    report = ROOT / "logs"
    report.mkdir(exist_ok=True)
    logger = logging.getLogger("workbench")
    logger.setLevel(logging.INFO)
    handler = RotatingFileHandler(report / "workbench.log", maxBytes=1024*1024,
                                  backupCount=2, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    sys.stdout = LogStream(logger, logging.INFO)
    sys.stderr = LogStream(logger, logging.ERROR)
    os.chdir(ROOT)
    try:
        import workbench_server as server
        server.RUN_MODE = "background"
        sys.argv = [str(ROOT / "workbench_server.py"), "--no-browser"]
        logger.info("Starting local Workbench %s; yt-dlp=%s; no browser.", server.VERSION, bool(shutil.which("yt-dlp")))
        server.main()
        logger.info("Workbench stopped.")
        return 0
    except OSError as exc:
        # Never record secrets, user transcripts, media URLs or exception payloads.
        logger.error("Startup/server OS error: %s, errno=%s, winerror=%s",
                     type(exc).__name__, exc.errno, getattr(exc, "winerror", None))
        return 1
    except Exception as exc:
        logger.error("Startup/server error: %s", type(exc).__name__)
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
