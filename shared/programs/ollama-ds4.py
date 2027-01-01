"""Ollama's API in front of a ds4-server, with a real Ollama's models beside it.

  ollama-ds4 --ssh lama.netbird
  OLLAMA_HOST=127.0.0.1:11435 ollama run deepseek-v4-flash

Requests for the ds4 model are translated to ds4's OpenAI-style API. All other
requests go to the real Ollama unchanged. Python's standard library is enough.
"""
import argparse, contextlib, datetime, hashlib, http.client, json, os, shlex, signal, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

OPTIONS = {"temperature": "temperature", "top_p": "top_p", "top_k": "top_k", "min_p": "min_p",
           "seed": "seed", "stop": "stop", "presence_penalty": "presence_penalty"}
USES = {"/api/chat", "/api/generate", "/api/embed", "/api/embeddings",
        "/v1/chat/completions", "/v1/completions", "/v1/embeddings", "/v1/responses", "/v1/messages"}
HOP = {"connection", "transfer-encoding", "content-length", "host", "keep-alive"}


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def stamp(seconds):
    return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def now():
    return stamp(time.time())


def call(base, method, path, body=None, headers=None, timeout=3600):
    url = urlsplit(base)
    conn = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=timeout)
    conn.request(method, path, body, headers or {"Content-Type": "application/json"})
    return conn, conn.getresponse()


def to_openai_messages(messages):
    """Ollama's tool calls have no ids and object arguments; OpenAI's have both as strings."""
    out, waiting, count = [], [], 0
    for m in messages:
        if m.get("images"):
            raise Refused(400, "this DeepSeek model takes text only, not images")
        new = {"role": m.get("role", "user"), "content": m.get("content") or ""}
        if m.get("thinking"):
            new["reasoning_content"] = m["thinking"]
        if m.get("tool_calls"):
            new["tool_calls"], waiting = [], []
            for c in m["tool_calls"]:
                count += 1
                f = c["function"]
                waiting.append((c.get("id") or f"call_{count}", f["name"]))
                new["tool_calls"].append({"id": waiting[-1][0], "type": "function", "function": {
                    "name": f["name"], "arguments": json.dumps(f.get("arguments") or {})}})
        if new["role"] == "tool":
            name = m.get("tool_name") or m.get("name")
            match = next((w for w in waiting if w[0] == m.get("tool_call_id")), None) \
                or next((w for w in waiting if w[1] == name), None) or (waiting or [None])[0]
            if match:
                waiting.remove(match)
                new["tool_call_id"] = match[0]
        out.append(new)
    return out


def to_openai(req, messages):
    body = {"model": "deepseek-v4-flash", "messages": to_openai_messages(messages),
            "stream": True, "stream_options": {"include_usage": True}}
    options = req.get("options") or {}
    body.update({new: options[old] for old, new in OPTIONS.items() if options.get(old) is not None})
    if (options.get("num_predict") or 0) > 0:
        body["max_tokens"] = options["num_predict"]
    if req.get("tools"):
        body["tools"] = req["tools"]
    think = req.get("think")
    if isinstance(think, str):
        body["reasoning_effort"] = think
    elif think is not None:
        body["think"] = think
    # ds4 has no constrained output, so the wanted format is asked for in words.
    if req.get("format"):
        schema = "" if req["format"] == "json" else " matching this schema: " + json.dumps(req["format"])
        body["messages"].insert(0, {"role": "system", "content":
                                    "Reply with only valid JSON, without a code fence," + (schema or " and nothing else.")})
    return body


class Engine:
    """Runs ds4-server while it is needed. Without a command, it is started by someone else."""

    def __init__(self, args):
        self.args, self.command = args, shlex.split(args.run or "")
        self.process, self.active, self.last = None, 0, time.time()
        self.changed = threading.Condition(threading.RLock())
        if self.command:
            threading.Thread(target=self.watch, daemon=True).start()

    def model(self):
        """What ds4-server says about its model, or None while it is not running."""
        try:
            conn, res = call(self.args.ds4, "GET", "/v1/models", timeout=5)
            data = json.loads(res.read())["data"][0]
            conn.close()
            return data
        except (OSError, http.client.HTTPException, ValueError, LookupError):
            return None

    def free_gb(self):
        with open("/proc/meminfo") as f:
            return next(int(line.split()[1]) for line in f if line.startswith("MemAvailable")) / 1048576

    def unload_others(self):
        try:
            conn, res = call(self.args.ollama, "GET", "/api/ps", timeout=10)
            loaded = json.loads(res.read()).get("models") or []
            conn.close()
            for m in loaded:
                conn, res = call(self.args.ollama, "POST", "/api/generate",
                                 json.dumps({"model": m["model"], "keep_alive": 0}), timeout=60)
                res.read()
                conn.close()
        except (OSError, http.client.HTTPException, ValueError):
            pass

    def start(self):
        if not self.command or self.model():
            return
        self.stop()
        self.unload_others()
        limit = time.time() + 60
        while self.free_gb() < self.args.need:
            if time.time() > limit:
                raise Refused(503, f"DeepSeek needs {self.args.need} GB of free memory and "
                                   f"{self.free_gb():.0f} GB is free")
            time.sleep(1)
        self.process = subprocess.Popen(self.command, cwd=os.path.dirname(self.command[0]) or None)
        limit = time.time() + 600
        while not self.model():
            if self.process.poll() is not None or time.time() > limit:
                self.stop()
                raise Refused(503, "ds4-server did not start; its log says why")
            time.sleep(0.5)

    def stop(self):
        if self.process:
            self.process.terminate()
            try:
                self.process.wait(30)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            self.process = None

    def stop_when_idle(self):
        with self.changed:
            while self.process and self.active:
                self.changed.wait()
            self.stop()

    @contextlib.contextmanager
    def use(self):
        with self.changed:
            self.start()
            self.active += 1
        try:
            yield
        finally:
            with self.changed:
                self.active -= 1
                self.last = time.time()
                self.changed.notify_all()

    def until(self):
        if not self.command:
            return "2099-01-01T00:00:00Z"
        return stamp((time.time() if self.active else self.last) + self.args.idle * 60)

    def watch(self):
        while True:
            time.sleep(5)
            with self.changed:
                if self.process and not self.active and time.time() - self.last > self.args.idle * 60:
                    self.stop()


class Bridge(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, form, *args):
        if self.server.args.verbose:
            super().log_message(form, *args)

    def reply(self, value, status=200):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def chunk(self, data):
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
        self.wfile.flush()

    def ours(self, name):
        return (name or "").removesuffix(":latest") == self.server.args.name

    def entry(self):
        args = self.server.args
        name, size, changed = args.name + ":latest", 0, time.time()
        try:
            found = os.stat(args.file)
            size, changed = found.st_size, found.st_mtime
        except (OSError, TypeError):
            pass
        return {"name": name, "model": name, "modified_at": stamp(changed), "size": size,
                "digest": hashlib.sha256(f"{name} {os.path.realpath(args.file or '')} {size}".encode()).hexdigest(),
                "details": {"parent_model": "", "format": "gguf", "family": "deepseek4", "families": ["deepseek4"],
                            "parameter_size": args.params, "quantization_level": args.quant}}

    def incoming(self):
        """The request's body in pieces, whether it came with a length or in chunks."""
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            while size := int(self.rfile.readline().split(b";")[0], 16):
                while size:
                    data = self.rfile.read(min(size, 1 << 20))
                    if not data:
                        raise ConnectionError("the client stopped sending")
                    size -= len(data)
                    yield data
                self.rfile.readline()
            while self.rfile.readline().strip():
                pass
            return
        size = int(self.headers.get("Content-Length") or 0)
        while size and (data := self.rfile.read(min(size, 1 << 20))):
            size -= len(data)
            yield data

    def forward(self, body, base=None):
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        try:
            conn, res = call(base or self.server.args.ollama, self.command, self.path, body or None, headers)
        except OSError as error:
            return self.reply({"error": f"{base or self.server.args.ollama} does not answer: {error}"}, 502)
        self.send_response(res.status)
        for k, v in res.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        if self.command == "HEAD":
            self.end_headers()
        else:
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            while data := res.read1(65536):
                self.chunk(data)
            self.chunk(b"")
        conn.close()

    def do_HEAD(self):
        if self.path != "/":
            return self.forward(None)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path not in ("/api/tags", "/api/ps", "/v1/models"):
            return self.forward(None)
        models, key = [], "data" if path == "/v1/models" else "models"
        try:
            conn, res = call(self.server.args.ollama, "GET", path, timeout=10)
            models = json.loads(res.read()).get(key) or []
            conn.close()
        except (OSError, ValueError):
            pass
        found, entry = self.server.engine.model(), self.entry()
        if not found and path != "/api/ps" and self.server.engine.command:
            found = {"created": 0}
        if found and path == "/v1/models":
            models.insert(0, {"id": entry["name"], "object": "model", "owned_by": "library",
                              "created": found.get("created", 0)})
        elif found:
            # ds4 keeps the whole model on the GPU until it is stopped.
            extra = {"expires_at": self.server.engine.until(), "size_vram": entry["size"],
                     "context_length": found.get("context_length", 0)} if path == "/api/ps" else {}
            models.insert(0, entry | extra)
        self.reply({"object": "list", "data": models} if key == "data" else {"models": models})

    def do_DELETE(self):
        self.do_POST()

    def do_POST(self):
        if self.path.startswith("/api/blobs/"):
            return self.forward(self.incoming())
        body = b"".join(self.incoming())
        try:
            req = json.loads(body or b"{}")
        except ValueError:
            req = {}
        path, self.started = self.path.split("?")[0], False
        if not isinstance(req, dict) or not self.ours(req.get("model") or req.get("name")):
            # Another model is about to load, and there is memory for DeepSeek or for it.
            if path in USES and isinstance(req, dict) and not self.unloads(req):
                self.server.engine.stop_when_idle()
            return self.forward(body)
        try:
            if path.startswith("/v1/"):
                with self.server.engine.use():
                    return self.forward(body, self.server.args.ds4)
            self.answer(path, req)
        except BrokenPipeError:
            self.close_connection = True
        except Refused as error:
            self.fail(str(error), error.status)
        except (OSError, http.client.HTTPException) as error:
            self.fail(f"ds4-server does not answer at {self.server.args.ds4}: {error}", 502)

    def fail(self, message, status):
        if not self.started:
            return self.reply({"error": message}, status)
        self.chunk(json.dumps({"error": message}).encode() + b"\n")
        self.chunk(b"")

    def unloads(self, req):
        return str(req.get("keep_alive")) in ("0", "0s", "0m") and not req.get("messages") and not req.get("prompt")

    def answer(self, path, req):
        engine = self.server.engine
        if path in ("/api/chat", "/api/generate"):
            if self.unloads(req) and engine.command:
                engine.stop_when_idle()
                return self.reply({"model": req["model"], "created_at": now(), "response": "",
                                   "done": True, "done_reason": "unload"})
            with engine.use():
                return self.generate(req, chat=path == "/api/chat")
        if path != "/api/show":
            raise Refused(501, f"{path} does not work with the ds4 model")
        found = engine.model() or ({"context_length": self.server.args.ctx} if engine.command else None)
        if not found:
            raise Refused(502, f"ds4-server is not running at {self.server.args.ds4}")
        entry = self.entry()
        self.reply({"modelfile": "", "parameters": "", "template": "", "modified_at": entry["modified_at"],
                    "details": entry["details"], "capabilities": ["completion", "tools", "thinking"],
                    "model_info": {"general.architecture": "deepseek4",
                                   "deepseek4.context_length": found.get("context_length", 0),
                                   "deepseek4.embedding_length": 4096}})

    def generate(self, req, chat):
        begin, name = time.monotonic_ns(), req["model"]
        messages = list(req.get("messages") or [])
        if not chat and req.get("prompt"):
            messages = [{"role": "system", "content": req["system"]}] if req.get("system") else []
            messages.append({"role": "user", "content": req["prompt"], "images": req.get("images")})

        def part(text="", thinking="", tools=None, **more):
            if chat:
                message = {"role": "assistant", "content": text}
                message |= ({"thinking": thinking} if thinking else {}) | ({"tool_calls": tools} if tools else {})
                return {"model": name, "created_at": now(), "message": message, "done": False} | more
            return {"model": name, "created_at": now(), "response": text, "done": False} \
                | ({"thinking": thinking} if thinking else {}) | more

        # An empty request only loads the model, which has happened by now.
        if not messages:
            if not self.server.engine.model():
                raise Refused(502, f"ds4-server is not running at {self.server.args.ds4}")
            return self.reply(part(done=True, done_reason="load"))

        conn, res = call(self.server.args.ds4, "POST", "/v1/chat/completions", json.dumps(to_openai(req, messages)))
        if res.status != 200:
            raw = res.read().decode(errors="replace")
            try:
                raw = json.loads(raw)["error"]["message"]
            except (ValueError, LookupError, TypeError):
                pass
            raise Refused(res.status, raw)

        stream = req.get("stream", True)
        if stream:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            self.started = True

        text, thinking, calls, usage, reason, first, ended = [], [], {}, {}, "stop", None, False
        try:
            for line in res:
                if not line.startswith(b"data:"):
                    continue
                data = line[5:].strip()
                if data == b"[DONE]":
                    ended = True
                    break
                event = json.loads(data)
                if event.get("error"):
                    detail = event["error"]
                    raise Refused(500, detail.get("message", str(detail)) if isinstance(detail, dict) else str(detail))
                usage = event.get("usage") or usage
                for choice in event.get("choices") or []:
                    delta, reason = choice.get("delta") or {}, choice.get("finish_reason") or reason
                    for c in delta.get("tool_calls") or []:
                        slot = calls.setdefault(c.get("index", 0), {"name": "", "arguments": ""})
                        for key in slot:
                            slot[key] += (c.get("function") or {}).get(key) or ""
                    said, thought = delta.get("content") or "", delta.get("reasoning_content") or ""
                    if said or thought or delta.get("tool_calls"):
                        first = first or time.monotonic_ns()
                    if said or thought:
                        text.append(said)
                        thinking.append(thought)
                        if stream:
                            self.chunk(json.dumps(part(said, thought)).encode() + b"\n")
        finally:
            conn.close()
        if not ended:
            raise Refused(502, "ds4-server stopped before the reply was complete")

        try:
            tools = [{"function": {"name": c["name"], "arguments": json.loads(c["arguments"] or "{}")}}
                     for _, c in sorted(calls.items())]
        except ValueError:
            raise Refused(500, "the model wrote a tool call whose arguments are not valid JSON")
        end = time.monotonic_ns()
        first = first or end
        last = {"done": True, "done_reason": "length" if reason == "length" else "stop",
                "total_duration": end - begin, "load_duration": 0,
                "prompt_eval_count": usage.get("prompt_tokens", 0), "prompt_eval_duration": first - begin,
                "eval_count": usage.get("completion_tokens", 0), "eval_duration": max(end - first, 1)}
        if not stream:
            return self.reply(part("".join(text), "".join(thinking), tools, **last))
        if tools:
            self.chunk(json.dumps(part(tools=tools)).encode() + b"\n")
        self.chunk(json.dumps(part(**last)).encode() + b"\n")
        self.chunk(b"")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--listen", default="127.0.0.1:11435", help="address for the ollama client (%(default)s)")
    p.add_argument("--ds4", default="http://127.0.0.1:8000", help="ds4-server (%(default)s)")
    p.add_argument("--ollama", default="http://lama.netbird:11434", help="the real Ollama (%(default)s)")
    p.add_argument("--name", default="deepseek-v4-flash", help="the ds4 model's name (%(default)s)")
    p.add_argument("--file", help="the ds4 model's file, for its size and date")
    p.add_argument("--params", default="284.3B", help="parameter count to show (%(default)s)")
    p.add_argument("--quant", default="IQ2_XXS", help="quantization to show (%(default)s)")
    p.add_argument("--run", metavar="COMMAND", help="start ds4-server with COMMAND when it is needed")
    p.add_argument("--idle", type=float, default=10, help="minutes without use before it stops (%(default)s)")
    p.add_argument("--need", type=float, default=112, help="GB of free memory it needs to start (%(default)s)")
    p.add_argument("--ctx", type=int, default=32768, help="context length to show while it is off (%(default)s)")
    p.add_argument("--ssh", metavar="HOST", help="reach ds4-server on HOST's port 8000 through an SSH tunnel")
    p.add_argument("--verbose", action="store_true", help="print each request")
    args = p.parse_args()

    host, port = args.listen.rsplit(":", 1)
    server = ThreadingHTTPServer((host, int(port)), Bridge)
    server.daemon_threads = True
    tunnel = None
    if args.ssh:
        local = int(port) + 1
        args.ds4 = f"http://127.0.0.1:{local}"
        # -F none: the personal SSH config's own forwards stay with the normal sessions.
        tunnel = subprocess.Popen(["ssh", "-F", "none", "-N", "-o", "ExitOnForwardFailure=yes",
                                   "-o", "ServerAliveInterval=30", "-L", f"127.0.0.1:{local}:127.0.0.1:8000", args.ssh])
    server.args, server.engine = args, Engine(args)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print(f"{args.name} and {args.ollama}'s models: OLLAMA_HOST={args.listen} ollama ls", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.engine.stop()
        if tunnel:
            tunnel.terminate()


if __name__ == "__main__":
    main()
