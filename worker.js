import { DurableObject } from "cloudflare:workers";

export class GameRoom extends DurableObject {
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  webSocketMessage(sender, message) {
    const payload = typeof message === "string"
      ? message
      : new TextDecoder().decode(message);

    let data;
    try { data = JSON.parse(payload); } catch (error) { data = null; }

    if (data && (data.type === "join" || data.type === "heartbeat")) {
      sender.serializeAttachment({
        id: data.id || data.sender,
        name: data.name || "A player",
        leaving: false
      });
    } else if (data && data.type === "player-left") {
      const attachment = sender.deserializeAttachment() || {};
      attachment.leaving = true;
      sender.serializeAttachment(attachment);
    }

    for (const socket of this.ctx.getWebSockets()) {
      try {
        if (socket.readyState === WebSocket.OPEN) socket.send(payload);
      } catch (error) {
        // Ignore sockets that closed while the room was broadcasting.
      }
    }
  }

  webSocketClose(socket, code, reason) {
    const attachment = socket.deserializeAttachment() || {};
    if (attachment.id && !attachment.leaving) {
      const payload = JSON.stringify({
        type: "player-left",
        id: attachment.id,
        name: attachment.name || "A player",
        reason: "disconnect"
      });
      for (const peer of this.ctx.getWebSockets()) {
        try {
          if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(payload);
        } catch (error) {
          // Ignore sockets that closed while the room was notifying peers.
        }
      }
    }
    try { socket.close(code, reason); } catch (error) {}
  }

  webSocketError(socket) {
    try { socket.close(1011, "WebSocket error"); } catch (error) {}
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/health") {
      return Response.json({
        status: "online",
        service: "Micropolis Multiplayer",
        transport: "Cloudflare Durable Objects WebSocket"
      });
    }

    if (url.pathname !== "/channel") return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }

    const channelName = url.searchParams.get("name");
    if (!channelName || channelName.length > 200) {
      return Response.json({ error: "A valid channel name is required." }, { status: 400 });
    }

    const id = env.GAME_ROOMS.idFromName(channelName);
    const room = env.GAME_ROOMS.get(id);
    return room.fetch(request);
  }
};

// Trigger a coordinated multiplayer Worker deployment.
// Deployment refresh requested.
