// The tuxpool theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in tuxpool.settings.json and the generated tuxpool.settings.ts;
// change them with `astryx experimental theme editor set tuxpool ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {tuxpoolSettings} from './tuxpool.settings';

export const tuxpoolTheme = defineTheme({
  extends: tuxpoolSettings,
  name: 'tuxpool',
});
