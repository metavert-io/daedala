// Rainworks graph builder overloads.
import type {NodeRef,PluginSpec} from 'daedala';
declare const plugin: PluginSpec;
export default plugin;
declare module 'daedala' {
  interface GraphBuilder {
    /** Coupled rain, moving scoops, wheel, gears and tuned bell contacts. */
    carillon(name: string, settings?: {
      /** Duration in seconds. Default 12 */
      seconds?: number;
      /** Rainfall in mm per hour. Default 32 */
      rain?: number;
      /** Play a storm with a dry tail. Default false */
      storm?: boolean;
      /** Counterweights in kg, left to right. Default [0.154,0.206,0.115] */
      weights?: readonly [number,number,number];
      /** Relative inlet openings. Default [1,1,1] */
      gates?: readonly [number,number,number];
      /** Fraction directed to the wheel. Default 0.35 */
      wheelShare?: number;
      /** Keep events and pivot arm coordinates at 30 fps. Default false */
      record?: boolean;
    }): NodeRef;
    /** Tangential impulse wheel with opposing reflected load. */
    waterwheel(name: string, settings?: {
      /** Duration in seconds. Default 12 */
      seconds?: number;
      /** Input kg per second. Default 0.15 */
      flow?: number;
      /** Jet head in metres. Default 2.38 */
      head?: number;
      /** Pinion load in N m. Default 0.033 */
      load?: number;
    }): NodeRef;
    /** Vertical reservoirs connected in series with overflow bypass. */
    hydraulicNetwork(name: string, settings?: {
      /** Duration in seconds. Default 12 */
      seconds?: number;
      /** Input kg per second. Default 0.15 */
      flow?: number;
      /** kg per stage Default 3 */
      capacity?: number;
      /** Outlet area, square metres. Default 0.00078 */
      opening?: number;
      /** Reservoir count. Default 2 */
      stages?: number;
    }): NodeRef;
    /** Bending modes of a bell, plate, bar or open pipe. */
    resonator(name: string, settings?: {
      /** Boundary model. Default "bell" */
      kind?: "pipe" | "bar" | "bell" | "plate";
      /** m Default 0.45 */
      diameter?: number;
      /** m Default 0.5 */
      length?: number;
      /** m Default 0.24 */
      width?: number;
      /** m Default 0.017 */
      thickness?: number;
    }): NodeRef;
    /** One-axis spring, damper, shaft and hard stops. */
    mechanism(name: string, settings?: {
      /** Duration in seconds. Default 12 */
      seconds?: number;
      /** N m Default 0.1 */
      torque?: number;
      /** kg m² Default 0.2 */
      inertia?: number;
      /** N m/rad Default 0.2 */
      spring?: number;
      /** N m s/rad Default 0.3 */
      drag?: number;
      /** Symmetric travel, radians. Default 1.57 */
      stop?: number;
    }): NodeRef;
    /** Search three counterweights for a requested ratio of strike counts from a dry start. */
    tuneCarillon(name: string, settings?: {
      /** mm/h Default 32 */
      rain?: number;
      /** Positive whole beat counts. Default [3,4,5] */
      ratio?: readonly [number,number,number];
    }): NodeRef;
  }
}
