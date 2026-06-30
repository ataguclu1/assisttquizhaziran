import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import router from "./routes";
import { logger } from "./lib/logger";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

// ── Production: serve the quiz frontend ────────────────────────────────────
// In dev, Vite handles the frontend on its own port via the reverse proxy.
// In production (NODE_ENV=production), the API server also serves the quiz UI.
if (process.env["NODE_ENV"] === "production") {
  // Path from dist/index.mjs → ../../quiz (the monorepo quiz artifact)
  const quizPublic = path.resolve(__dirname, "../../quiz/dist/public");
  const quizHtml   = path.resolve(__dirname, "../../quiz/index.html");

  // Serve compiled Vite assets if available, otherwise fall back to raw HTML
  app.use(express.static(quizPublic, { index: "index.html" }));
  app.use(express.static(path.resolve(__dirname, "../../quiz"), { index: "index.html" }));

  // SPA catch-all — send the quiz HTML for any non-API route
  app.get(/^(?!\/api).*/, (_req, res) => {
    const compiled = path.join(quizPublic, "index.html");
    res.sendFile(existsSync(compiled) ? compiled : quizHtml);
  });
}

export default app;
