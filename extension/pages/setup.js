const button = document.querySelector("#allow");
const done = document.querySelector("#done");

async function show() {
  const allowed = await chrome.permissions.contains({ origins: ["<all_urls>"] });
  button.hidden = allowed;
  done.hidden = !allowed;
}

button.addEventListener("click", async () => {
  await chrome.permissions.request({ origins: ["<all_urls>"] });
  await show();
});

show();
