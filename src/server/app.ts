import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  DEFAULT_LAUNCH_OPTIONS,
  LAUNCH_CHOICES,
  type LaunchOptions,
} from "../shared/launch-options.ts";
import { REVISION_HEADER } from "../shared/state-protocol.ts";
import type { Chats } from "./chats.ts";
import { DirectoryError } from "./directories.ts";
import { type Service, ServiceError } from "./service.ts";
import { mountStatic } from "./static.ts";
import { NoTmuxServerError } from "./tmux.ts";

/**
 * The JSON object in a request body ({} when there is none). A body must be declared
 * `application/json`: a page on another site cannot send that without a preflight the
 * server never grants, so it is a second line behind the Origin check.
 */
async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text === "") return {};
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    throw new HTTPException(415, { message: "Send the body as application/json" });
  }
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads Launch options from a request. A field left out is Default; a value that is not one
 * of the choices is refused, naming the field (`claude.model`).
 */
function parseLaunchOptions(
  value: unknown,
): { options: LaunchOptions } | { error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { error: "claude must be an object" };
  }
  const given = value as Record<string, unknown>;
  const options: LaunchOptions = { ...DEFAULT_LAUNCH_OPTIONS };
  for (const field of ["model", "effort", "advisor"] as const) {
    const choice = given[field];
    if (choice === undefined) continue;
    const choices: readonly unknown[] = LAUNCH_CHOICES[field];
    if (!choices.includes(choice)) {
      return {
        error: `claude.${field} must be one of ${LAUNCH_CHOICES[field].join(", ")}`,
      };
    }
    (options as unknown as Record<string, unknown>)[field] = choice;
  }
  if (given.focusView !== undefined) {
    if (typeof given.focusView !== "boolean") {
      return { error: "claude.focusView must be true or false" };
    }
    options.focusView = given.focusView;
  }
  return { options };
}

/** The JSON HTTP API. */
export function createApp(
  service: Service,
  chats: Chats,
  options: {
    /** The folder picker's root: Home. */
    pickerRoot: string;
    webDir?: string;
    /**
     * Called after every request that changed something, so open clients hear about it.
     * Returns the state revision from which the change shows; the response carries it in
     * the `State-Revision` header, so the client that made the change can wait for it.
     */
    onMutation?: () => number;
  },
): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: error.message }, error.status);
    }
    if (error instanceof ServiceError) {
      const status =
        error.kind === "not_found" ? 404 : error.kind === "conflict" ? 409 : 422;
      return c.json({ ...error.details, error: error.message }, status);
    }
    if (error instanceof NoTmuxServerError) {
      return c.json({ error: error.message }, 503);
    }
    console.error(error);
    return c.json({ error: "Internal error" }, 500);
  });

  // Any API call that is not a read and succeeded may have changed the state.
  app.use("/api/*", async (c, next) => {
    await next();
    if (c.req.method === "GET" || c.res.status >= 400) return;
    const revision = options.onMutation?.();
    if (revision !== undefined) c.res.headers.set(REVISION_HEADER, String(revision));
  });

  // `k-bench status` asks this. It is behind the access guard like everything else, so the
  // caller must send the owner's login.
  app.get("/api/health", (c) => c.json({ status: "ok" }));

  app.get("/api/state", async (c) => c.json(await service.getState()));

  // The folder picker. Without a path it lists where the picker opens; every answer names
  // the picker root (Home), which the picker shows among its Places.
  app.get("/api/directories", async (c) => {
    const root = options.pickerRoot;
    const path = c.req.query("path") || service.pickerStart(root);
    try {
      const hidden = c.req.query("hidden") === "1";
      return c.json({ ...(await service.listDirectories(path, { hidden })), root });
    } catch (error) {
      if (error instanceof DirectoryError) {
        throw new ServiceError("invalid", error.message);
      }
      throw error;
    }
  });

  app.post("/api/workspaces", async (c) => {
    const body = await jsonBody(c.req.raw);
    const folder = optionalString(body.folder);
    if (!folder) throw new ServiceError("invalid", "folder is required");
    const workspace = await service.createWorkspace({
      folder,
      name: optionalString(body.name),
      createMissingFolders: body.createMissingFolders === true,
    });
    return c.json(workspace, 201);
  });

  // Declared before `/:id` routes so "order" is never taken for an id.
  app.put("/api/workspaces/order", async (c) => {
    const { ids } = await jsonBody(c.req.raw);
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      throw new ServiceError("invalid", "ids must be a list of Workspace ids");
    }
    service.reorderWorkspaces(ids);
    return c.json({ ids });
  });

  app.patch("/api/workspaces/:id", async (c) => {
    const body = await jsonBody(c.req.raw);
    const workspace = await service.updateWorkspace(c.req.param("id"), {
      name: optionalString(body.name),
      folder: optionalString(body.folder),
      createMissingFolders: body.createMissingFolders === true,
    });
    return c.json(workspace);
  });

  app.post("/api/workspaces/:id/open", async (c) =>
    c.json(await service.openWorkspace(c.req.param("id"))),
  );

  // The whole record: the tabs in order, and the one shown (null for the Worker).
  app.put("/api/workspaces/:id/right-pane", async (c) => {
    const { shown, tabs } = await jsonBody(c.req.raw);
    if (!Array.isArray(tabs) || !tabs.every((id) => typeof id === "string")) {
      throw new ServiceError("invalid", "tabs must be a list of Session ids");
    }
    if (shown !== null && typeof shown !== "string") {
      throw new ServiceError("invalid", "shown must be a Session id or null");
    }
    service.setRightPane(c.req.param("id"), { shown, tabs });
    return c.json({ shown, tabs });
  });

  app.delete("/api/workspaces/:id", async (c) => {
    await service.deleteWorkspace(c.req.param("id"));
    return c.body(null, 204);
  });

  app.put("/api/workspaces/:id/sessions/order", async (c) => {
    const { ids } = await jsonBody(c.req.raw);
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      throw new ServiceError("invalid", "ids must be a list of Session ids");
    }
    service.reorderSessions(c.req.param("id"), ids);
    return c.json({ ids });
  });

  app.post("/api/workspaces/:id/sessions", async (c) => {
    const body = await jsonBody(c.req.raw);
    // `claude` makes it a Claude Session; its Launch options are checked before anything starts.
    let launchOptions: LaunchOptions | undefined;
    if (body.claude !== undefined) {
      const parsed = parseLaunchOptions(body.claude);
      if ("error" in parsed) throw new ServiceError("invalid", parsed.error);
      launchOptions = parsed.options;
    }
    const session = await service.createSession(
      c.req.param("id"),
      optionalString(body.name),
      launchOptions,
    );
    return c.json(session, 201);
  });

  app.get("/api/claude/launch-options", (c) => c.json(service.lastLaunchOptions()));

  app.patch("/api/sessions/:id", async (c) => {
    const body = await jsonBody(c.req.raw);
    return c.json(
      service.renameSession(c.req.param("id"), optionalString(body.name) ?? ""),
    );
  });

  app.delete("/api/sessions/:id", async (c) => {
    await service.deleteSession(c.req.param("id"));
    return c.body(null, 204);
  });
  app.post("/api/sessions/:id/restart", async (c) =>
    c.json(await service.restartSession(c.req.param("id"))),
  );

  app.get("/api/sessions/:id/chat/page", async (c) =>
    c.json(await chats.page(c.req.param("id"), c.req.query("before"))),
  );
  app.post("/api/sessions/:id/chat/send", async (c) => {
    const { text, how } = await jsonBody(c.req.raw);
    if (typeof text !== "string") throw new ServiceError("invalid", "text is required");
    if (how !== "send" && how !== "edit") {
      throw new ServiceError("invalid", 'how must be "send" or "edit"');
    }
    await chats.send(c.req.param("id"), { text, how });
    return c.body(null, 204);
  });
  app.post("/api/sessions/:id/chat/stop", async (c) => {
    await chats.stop(c.req.param("id"));
    return c.body(null, 204);
  });

  app.put("/api/settings/context-used", async (c) => {
    const { yellowFrom, redFrom } = await jsonBody(c.req.raw);
    return c.json(service.setContextUsedSetting({ yellowFrom, redFrom }));
  });
  app.delete("/api/settings/context-used", (c) => {
    service.resetContextUsedSetting();
    return c.body(null, 204);
  });

  // Last, so it only answers what the API did not.
  if (options.webDir) mountStatic(app, options.webDir);

  return app;
}
