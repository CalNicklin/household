import { type Attachment, AttachmentKind, Channel, Limits, zAppMessageInput, zAppMessageOutput } from "@household/contracts";
import { bodyLimit } from "hono/body-limit";
import { accept } from "../../coordinator/accept.ts";
import type { Adapter } from "../registry.ts";

/**
 * The app as a channel (CH-2): the composer and every button post here. A tap is a normal message
 * with a ref attachment (CH-8); speech arrives as text with `spoken` (MOM-8); a photo (RTN-1) is held
 * in memory for its job and never stored (RTN-2). The person is the
 * logged-in session (CH-3); there is no business logic here (CH-11).
 */
export const adapter: Adapter = {
  name: "app",
  privateRoutes: (app, rt) => {
    // limit: maxPhotoBytes
    const maxSize = Math.ceil((Limits.maxPhotoBytes.value * 4) / 3) + Limits.maxInboundTextChars.value * 4 + 4096;
    app.post("/api/messages", bodyLimit({ maxSize, onError: (c) => c.json({ error: "That photo is too big to read." }, 413) }), async (c) => {
      const body = zAppMessageInput.parse(await c.req.json());
      const attachments: Attachment[] = [];
      const dedupeKey = `app:${c.get("person")}:${body.clientId}`;
      // RTN-1 / RTN-2: a photo is held in memory for its job, never stored; the message only says one came.
      if (body.photo !== undefined) {
        rt.photos.hold(dedupeKey, { bytes: Buffer.from(body.photo.data, "base64"), mediaType: body.photo.mediaType });
        attachments.push({ kind: AttachmentKind.image, mediaType: body.photo.mediaType });
      }
      if (body.ref !== undefined) {
        const ref: Attachment = { kind: AttachmentKind.ref, ref: body.ref };
        if (body.action !== undefined) Object.assign(ref, { action: body.action });
        if (body.value !== undefined) Object.assign(ref, { value: body.value });
        attachments.push(ref);
      }
      const accepted = await accept(rt, {
        household: rt.env.HOUSEHOLD_ID,
        person: c.get("person"),
        channel: Channel.app,
        text: body.text,
        attachments,
        dedupeKey,
        receivedAt: rt.ports.clock.now().toISOString(),
      });
      return c.json(zAppMessageOutput.parse(accepted));
    });
  },
};
