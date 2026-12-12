import { installMockBackend } from "./mock-backend";

const backend = installMockBackend();
// The mocked store is in-memory. Restart tests can carry a real saved
// snapshot across one reload without retaining PTYs or other mock state.
const snapshot = sessionStorage.getItem("e2e.workspaceSnapshot");
if (snapshot) {
  sessionStorage.removeItem("e2e.workspaceSnapshot");
  backend.state.store.set("workspaceSnapshot", JSON.parse(snapshot));
}
