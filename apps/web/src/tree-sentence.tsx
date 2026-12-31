import { type ComponentProps, createContext, useContext, useLayoutEffect } from "react";

/** Opens the tree when it is folded. */
export const ShowTree = createContext(() => {});

/** The sentence of a command that failed, in the tree. A folded tree opens for it. */
export function TreeSentence({ children, ...sentence }: ComponentProps<"p">) {
  const showTree = useContext(ShowTree);
  useLayoutEffect(() => { showTree(); }, [showTree, children]);
  return <p {...sentence}>{children}</p>;
}
