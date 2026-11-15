import React, { type ReactNode } from "react";

type MapComponentProps = {
  children?: ReactNode;
};

const MapView = ({ children }: MapComponentProps) => <>{children}</>;
export const Marker = () => null;
export const UrlTile = () => null;
export type Region = {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
};

export default MapView;
