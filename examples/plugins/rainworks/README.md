# Rainworks

[The Rain Pavilion](https://github.com/metavert-io/rain-pavilion) turns rain into music. This example provides its fixed-step physics, contact events and tuning tools. Copy the directory into a project's `plugins/` folder. It uses the host's cloth solver, including its dry-weather runoff and conservation fixes.

From the Daedala repository root, run the [graph checks](checks/answers.ts).

```sh
node bin/daedala.js plugin test --project examples/plugins/rainworks
```

```ts
const chain = g.hydraulicNetwork('storage', { stages: 3, seconds: 30, flow: .25 });
g.assert('balance', chain, { expect: 'within(detail.hydraulicNetwork.residual, 0, 1e-9)' });
const performance = g.carillon('bells', { rain: 32, seconds: 20, record: true });
```

The model runs at 120 Hz. Use SI units except for rainfall in mm/h. Each op stores its report in `detail` under its name.

| Operation | Result |
| --- | --- |
| hydraulicNetwork | Stored, discharged and bypassed mass, input and residual in kg |
| waterwheel | Tangential jet driving a wheel and pinion against a reflected load |
| mechanism | Angle and speed of a damped single-axis joint with symmetric stops |
| resonator | Approximate frequencies of a bell, bar, plate or open pipe |
| carillon | Three tipping scoops with hammer contacts, wheel and cams. Recording includes timed events and 30 fps point animation. |
| tuneCarillon | Counterweights for a requested strike ratio, checked in a forward run |

The series network accounts separately for overflow. The instrument also tracks mass in flight. A scoop uses an effective lever arm and a stop, and a strike follows a contact. These are lumped models. For a renderer, use [instrument.js](instrument.js) to step or replay the whole instrument, [physics.js](physics.js) for individual components and [cascade.js](cascade.js) for paddle runoff. With the Daedala peer installed, run `node --test test/*.test.js` here for the conservation, reproducibility and tuning tests.
