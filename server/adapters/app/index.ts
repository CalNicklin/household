import { type Attachment, AttachmentKind, Channel, Limits, PhotoMediaType, zAppMessageInput, zAppMessageOutput } from "@household/contracts";
import { bodyLimit } from "hono/body-limit";
import { accept } from "../../coordinator/accept.ts";
import type { Adapter } from "../registry.ts";

/** RTN-1: the bytes start as the kind of photo they say they are (JPEG, PNG or WebP). */
function isImage(bytes: Uint8Array, mediaType: PhotoMediaType): boolean {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (mediaType === PhotoMediaType.jpeg) return head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (mediaType === PhotoMediaType.png) return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP";
}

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
      // A resend of one already handled holds nothing: its job has run and won't drop the bytes again.
      const photo = body.photo === undefined ? null : { bytes: Buffer.from(body.photo.data, "base64"), mediaType: body.photo.mediaType };
      if (photo !== null && !isImage(photo.bytes, photo.mediaType)) return c.json({ error: "That doesn't look like a photo." }, 415);
      const heldAlready = rt.photos.get(dedupeKey) !== null;
      if (photo !== null) {
        rt.photos.hold(dedupeKey, photo);
        attachments.push({ kind: AttachmentKind.image, mediaType: photo.mediaType });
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
      }).catch((error: unknown) => {
        if (!heldAlready) rt.photos.drop(dedupeKey);
        throw error;
      });
      if (accepted.duplicate && !heldAlready) rt.photos.drop(dedupeKey);
      return c.json(zAppMessageOutput.parse(accepted));
    });
  },
};
