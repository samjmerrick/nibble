// Sign in with the platform's PocketBase (shared by every app on this origin), then give Nibble the token as a cookie.
const pb = new PocketBase(location.origin);
const status = document.getElementById("status");
const button = document.getElementById("google");
const SIGNED_OUT = "nibble-signed-out";
if (location.search === "?out") { localStorage.setItem(SIGNED_OUT, "1"); history.replaceState(null, "", location.pathname); }

async function enter() {
  const res = await fetch("/nibble/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: pb.authStore.token }) });
  if (res.ok) { localStorage.removeItem(SIGNED_OUT); location.replace("/nibble/"); return; }
  throw new Error((await res.json()).message);
}
const failed = (e) => { status.textContent = e.message; button.disabled = false; };

button.addEventListener("click", () => {
  status.textContent = "";
  button.disabled = true;
  // Called straight from the click, so the browser lets the Google window open. The platform's kit signs in through
  // Safari in a Home Screen app on iPhone; without it, Google as before.
  const signIn = window.bee ? window.bee.signIn(pb) : pb.collection("users").authWithOAuth2({ provider: "google" });
  signIn.then(enter).catch(failed);
});

// Already signed in to another app here: go straight in, unless you signed out of Nibble.
if (pb.authStore.isValid && !localStorage.getItem(SIGNED_OUT)) {
  button.disabled = true;
  enter().catch(failed);
}
