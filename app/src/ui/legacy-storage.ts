// Imported first by main.tsx, so keys saved before the rename are moved before any module reads them.
import { adoptLegacyStorage } from './storage';

adoptLegacyStorage();
