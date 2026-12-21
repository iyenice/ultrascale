import { createStore } from "jotai";

/** One shared store, so code outside React (the queue runner) sees the same state. */
export const appStore = createStore();
