export function deviceFrame(platform: string, key: string, orientation?: string, posture?: string): {
  width: number; height: number; watch: boolean; lens?: string;
  top: number; bottom: number; left: number; right: number;
};
export function wrapDeviceFrame(frame: ReturnType<typeof deviceFrame>, screen: string, bezel: boolean): string;
