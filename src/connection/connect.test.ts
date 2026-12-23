import { describe, expect, it } from "vitest";
import { planConnection } from "./connect.js";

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
