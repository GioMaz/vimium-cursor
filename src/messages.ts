/** Background to the page's top frame. */
export const TOGGLE = "vim-cursor:toggle";

/** Top frame to the background, so that it can update the badge. */
export interface StateMessage {
  type: "vim-cursor:state";
  blocked: boolean;
}
