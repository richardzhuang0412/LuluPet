// Which copy of the web app this is. `false` here = a pair's own deployment (scripts/deploy_web.sh on their Firebase
// Hosting); scripts/deploy_web_public.sh rewrites this file to `true` in the public copy (app.richzlulupet.com), which
// cannot offer things that only work with the pair's own Cloud Functions (Web Push: subscriptions are per origin and
// per VAPID key, and a self-hosted pair's pushes are sent by its own functions with its own key).
export const PUBLIC_SITE = false;
