/** The inspector host mounted with the inspector open, as a deep link mounts it. */
import { mountInspectorHost } from "./index.browser.fixture";

export default (root: HTMLElement) => mountInspectorHost(root, true);
