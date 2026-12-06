"""Local preview server with byte ranges for browser video seeking."""
import functools
import argparse
import http.server
import re
import webbrowser
from pathlib import Path

PROJECT = Path(__file__).resolve().parent


def parse_range(value, size):
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", value.strip())
    if not match or size <= 0:
        raise ValueError("Unsupported range")
    first, last = match.groups()
    if not first:
        if not last or int(last) <= 0:
            raise ValueError("Empty suffix range")
        return max(0, size - int(last)), size - 1
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if start >= size or end < start:
        raise ValueError("Unsatisfiable range")
    return start, end


class VideoRangeHandler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        self.byte_range = None
        path = Path(self.translate_path(self.path))
        if path.suffix.lower() != ".mp4" or not path.is_file():
            return super().send_head()
        source = path.open("rb")
        stat = path.stat()
        size = stat.st_size
        modified = self.date_time_string(stat.st_mtime)
        requested = self.headers.get("Range")
        if self.headers.get("If-Range") not in (None, modified):
            requested = None
        if requested:
            try:
                self.byte_range = parse_range(requested, size)
            except ValueError:
                source.close()
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None
        start, end = self.byte_range or (0, size - 1)
        self.send_response(206 if self.byte_range else 200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Last-Modified", modified)
        if self.byte_range:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        return source

    def copyfile(self, source, output):
        try:
            if self.byte_range is None:
                return super().copyfile(source, output)
            start, end = self.byte_range
            source.seek(start)
            remaining = end - start + 1
            while remaining:
                chunk = source.read(min(64 * 1024, remaining))
                if not chunk:
                    break
                output.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass


def create_server(start_port=5173, attempts=20):
    handler = functools.partial(VideoRangeHandler, directory=str(PROJECT))
    for port in range(start_port, start_port + attempts):
        try:
            return http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
        except OSError as error:
            if error.errno not in (48, 98, 10048):
                raise
    raise OSError("找不到可用的本地端口，请关闭其他服务后重试。")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--open-browser", action="store_true")
    args = parser.parse_args()
    with create_server() as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"花卉网页已启动：{url}", flush=True)
        print("使用期间请保持这个窗口打开；按 Ctrl+C 停止服务。", flush=True)
        if args.open_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
