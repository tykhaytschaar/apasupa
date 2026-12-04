// REST API: GET /api/lists, GET /api/lists/:slug, POST /api/lists
import { getStore } from "@netlify/blobs";
import { createListsHandler, verifyTurnstile } from "../../lib/api.mjs";

export default createListsHandler({
  store: () => getStore({ name: "flupster-lists", consistency: "strong" }),
  verifyCaptcha: (token, ip) =>
    verifyTurnstile(token, ip, { secret: process.env.TURNSTILE_SECRET_KEY }),
});

export const config = {
  path: ["/api/lists", "/api/lists/:slug"],
};
