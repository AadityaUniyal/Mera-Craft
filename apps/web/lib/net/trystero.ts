/**
 * A room over WebRTC, using Trystero (Phase 7.2). Browser only; imported on demand so the library
 * stays out of every other page.
 *
 * How peers find each other: Trystero's default strategy publishes an encrypted WebRTC offer on
 * public Nostr relays under a topic derived from the app id and the room name. The room code is
 * also the room password, so the offers are encrypted with a key derived from it: a relay sees
 * that someone is looking for peers, not what they say. Connections are then direct and encrypted
 * (DTLS). Public STUN servers (Google, Cloudflare) help each browser learn its public address.
 * There is no TURN server, so two players behind strict NATs may fail to connect.
 *
 * What other players learn: a throwaway peer id (identity "none": nothing is stored in the
 * browser) and, as with any WebRTC call, the IP address the connection uses.
 */

import type { JsonValue } from "trystero";
import { MAX_PLAYERS, type RoomLink, type Wire } from "./room";

/** Unique per app; rooms of other apps on the same relays never meet ours. */
export const APP_ID = "lanternfall.mera-craft.v1";

export interface OpenRoom {
  link: RoomLink;
  /** Called when another browser connects. */
  onPeerJoin(fn: (peer: string) => void): void;
  /** Called with a short code when something goes wrong (room full, relays unreachable, connection failed). */
  onError(fn: (code: string) => void): void;
  /** Round-trip time to a peer, in milliseconds. */
  ping(peer: string): Promise<number>;
  leave(): Promise<void>;
}

export async function openRoom(code: string): Promise<OpenRoom> {
  const { joinRoom } = await import("trystero");
  const room = joinRoom({ appId: APP_ID, password: code, maxUsers: MAX_PLAYERS, identity: "none" }, `night-${code}`);
  const self = await room.getSelf();
  const action = room.makeAction<JsonValue>("lf");
  const messageFns: ((m: Wire, from: string) => void)[] = [];
  const leaveFns: ((peer: string) => void)[] = [];
  action.onMessage((data, ctx) => {
    // Unchecked here on purpose: the lobby and lockstep check every message they read.
    for (const fn of messageFns) fn(data as unknown as Wire, ctx.peerId);
  });
  room.onPeerLeave(({ peerId }) => {
    for (const fn of leaveFns) fn(peerId);
  });
  const link: RoomLink = {
    id: self.peerId,
    send: (m, to) => {
      action.send(m as unknown as JsonValue, to ? { target: to } : undefined).catch(() => {
        // A peer that left mid-send; onPeerLeave reports it.
      });
    },
    onMessage: (fn) => {
      messageFns.push(fn);
    },
    onLeave: (fn) => {
      leaveFns.push(fn);
    },
  };
  return {
    link,
    onPeerJoin: (fn) => {
      room.onPeerJoin(({ peerId }) => fn(peerId), { replay: true });
    },
    onError: (fn) => {
      room.onError((e) => fn(e.code));
    },
    ping: (peer) => room.ping(peer),
    leave: () => room.leave(),
  };
}
