import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostClientConfig, planConnection } from "./connect.js";

describe("hostClientConfig", () => {
  const token = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
  const plan = {
    connection: "127.0.0.1:6767",
    password: null,
    localCredentialHome: null,
  };
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "paseo-tui-connect-"));
    await writeFile(
      join(home, "paseo.pid"),
      JSON.stringify({ listen: "127.0.0.1:6767" }),
    );
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("signs in with the local credential of the daemon's home", async () => {
    await writeFile(join(home, "local-credential"), token);
    expect(
      hostClientConfig({ ...plan, localCredentialHome: home }),
    ).toMatchObject({ legacyLocalCredential: token });
  });
  it("has no credential without a home, or a file in it", () => {
    for (const localCredentialHome of [null, home]) {
      const config = hostClientConfig({ ...plan, localCredentialHome });
      expect(config).not.toHaveProperty("legacyLocalCredential");
      expect(config).not.toHaveProperty("password");
    }
  });
  it("passes the password on", () => {
    expect(hostClientConfig({ ...plan, password: "secret" })).toMatchObject({
      password: "secret",
    });
  });
  it("keeps bounded history pages and takes archived subagents, archive warnings and No project workspaces", () => {
    expect(hostClientConfig(plan).capabilities).toEqual({
      provider_subagent_archive: true,
      workspace_archive_warnings: true,
      projectless_workspaces: true,
    });
  });
});

describe("planConnection", () => {
  it("uses ownerEndpoint without password or local-credential and labels with listen", () => {
    const plan = planConnection(
      { kind: "home", home: "/home/user/.paseo" },
      {
        envPassword: "stale-env-password",
        resolveLocal: () => ({
          kind: "owner",
          connection: "/tmp/paseo-501/owner.sock",
          listen: "127.0.0.1:6767",
        }),
      },
    );

    expect(plan).toEqual({
      connection: "/tmp/paseo-501/owner.sock",
      label: "local (127.0.0.1:6767)",
      password: null,
      localCredentialHome: null,
    });
  });

  it("labels an owner-only local daemon with its socket description", () => {
    const plan = planConnection(
      { kind: "home", home: "/home/user/.paseo" },
      {
        resolveLocal: () => ({
          kind: "owner",
          connection: "/tmp/paseo-501/owner.sock",
          listen: null,
        }),
      },
    );

    expect(plan).toEqual({
      connection: "/tmp/paseo-501/owner.sock",
      label: "local (unix:///tmp/paseo-501/owner.sock)",
      password: null,
      localCredentialHome: null,
    });
  });

  it("uses local-credential for a listen-only local daemon when no password is set", () => {
    const plan = planConnection(
      { kind: "home", home: "/home/user/.paseo" },
      {
        envPassword: undefined,
        resolveLocal: () => ({
          kind: "listen",
          connection: "127.0.0.1:6767",
        }),
      },
    );

    expect(plan).toEqual({
      connection: "127.0.0.1:6767",
      label: "local (127.0.0.1:6767)",
      password: null,
      localCredentialHome: "/home/user/.paseo",
    });
  });

  it("skips local-credential for a listen-only local daemon when PASEO_PASSWORD is set", () => {
    const plan = planConnection(
      { kind: "home", home: "/home/user/.paseo" },
      {
        envPassword: "secret",
        resolveLocal: () => ({
          kind: "listen",
          connection: "127.0.0.1:6767",
        }),
      },
    );

    expect(plan).toEqual({
      connection: "127.0.0.1:6767",
      label: "local (127.0.0.1:6767)",
      password: "secret",
      localCredentialHome: null,
    });
  });

  it("orders password precedence as saved > address > env for remote hosts", () => {
    expect(
      planConnection(
        { kind: "host", connection: "tcp://build:6767?password=from-url" },
        { name: "build", savedPassword: "saved", envPassword: "env" },
      ),
    ).toEqual({
      connection: "tcp://build:6767?password=from-url",
      label: "build (tcp://build:6767)",
      password: "saved",
      localCredentialHome: null,
    });

    expect(
      planConnection(
        { kind: "host", connection: "tcp://build:6767?password=from-url" },
        { savedPassword: null, envPassword: "env" },
      ),
    ).toEqual({
      connection: "tcp://build:6767?password=from-url",
      label: "tcp://build:6767",
      password: "from-url",
      localCredentialHome: null,
    });

    expect(
      planConnection(
        { kind: "host", connection: "tcp://build:6767" },
        { savedPassword: null, envPassword: "env" },
      ),
    ).toEqual({
      connection: "tcp://build:6767",
      label: "tcp://build:6767",
      password: "env",
      localCredentialHome: null,
    });
  });
});
