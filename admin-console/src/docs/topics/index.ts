import { DOC_GROUPS, type DocTopic } from '../model';
import { ACCESS } from './access';
import { PLATFORM } from './platform';
import { PLUGINS_A } from './plugins';
import { PLUGINS_B } from './plugins-more';
import { START } from './start';
import { TRAFFIC } from './traffic';
import { TUTORIALS } from './tutorials';

const ALL: DocTopic[] = [...START, ...TUTORIALS, ...TRAFFIC, ...ACCESS, ...PLUGINS_A, ...PLUGINS_B, ...PLATFORM];

/** Every docs page, in sidebar order (grouped, in the order of DOC_GROUPS). */
export const TOPICS: readonly DocTopic[] = DOC_GROUPS.flatMap((g) => ALL.filter((t) => t.group === g));
