import "react";

// AnimXYZ composes entrances from its `xyz` utility attribute.
declare module "react" {
  // Type parameter name must match React's declaration to merge.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface HTMLAttributes<T> {
    xyz?: string;
  }
}
