import { spawn } from "node:child_process";
import { inventory } from "../discovery.js";
import { createServer } from "../server.js";
import { EXIT_FAILURE, EXIT_OK } from "./args.js";

function defaultOpenBrowser(ctx, url) {
  const cmd =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  const child = spawn(cmd[0], cmd.slice(1), {
    stdio: "ignore",
    detached: true,
    shell: false,
  });
  child.on("error", () => ctx.out("Open the displayed URL manually."));
  child.unref();
}

export function web(ctx, opts) {
  const server = createServer(ctx.root, () =>
    inventory(ctx.root, ctx.home, ctx.env, { extraConfigs: opts.extra }),
  );
  return new Promise((resolve) => {
    server.once("error", (error) => {
      ctx.err(
        error.code === "EADDRINUSE"
          ? `Port ${opts.port} is already in use. Choose another with --port N, or --port 0 for a free port.`
          : `Could not start web Studio: ${error.message}`,
      );
      resolve(EXIT_FAILURE);
    });
    server.listen(opts.port, "127.0.0.1", () => {
      const port = server.address().port;
      const url = `http://127.0.0.1:${port}`;
      ctx.out(
        opts.json
          ? JSON.stringify({ url, port })
          : `Knowledge Studio  |  ${url}  |  Ctrl+C to stop`,
      );
      if (!opts.noOpen) (ctx.openBrowser ?? defaultOpenBrowser)(ctx, url);
      const stop = () => {
        server.close(() => resolve(EXIT_OK));
        server.closeAllConnections?.();
      };
      for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
    });
  });
}
