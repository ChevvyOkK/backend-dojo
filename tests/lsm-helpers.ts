export * from '../src/engines/lsm';
import { mulberry32 } from '../src/engines/pipeline';
export const mulberryLike = (seed: number) => mulberry32(seed);
