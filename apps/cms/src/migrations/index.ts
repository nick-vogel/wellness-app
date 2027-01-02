import * as migration_20260709_190457_initial_schema from './20260709_190457_initial_schema';
import * as migration_20260710_185911_member_days_expand from './20260710_185911_member_days_expand';
import * as migration_20260711_134328_household_days_contract from './20260711_134328_household_days_contract';
import * as migration_20260713_154314_grams_per_serving from './20260713_154314_grams_per_serving';
import * as migration_20260715_192631_barcode_and_roles from './20260715_192631_barcode_and_roles';
import * as migration_20260803_185712_food_allergens from './20260803_185712_food_allergens';
import * as migration_20260911_201832_scans from './20260911_201832_scans';
import * as migration_20261223_222713_calorie_tracking_mode from './20261223_222713_calorie_tracking_mode';
import * as migration_20261224_014301_quick_entries from './20261224_014301_quick_entries';
import * as migration_20261224_150617_weight_tracker from './20261224_150617_weight_tracker';
import * as migration_20261224_192610_health_sync from './20261224_192610_health_sync';
import * as migration_20261224_203925_daily_health_totals from './20261224_203925_daily_health_totals';
import * as migration_20270101_215814_clear_hidden_ingredients from './20270101_215814_clear_hidden_ingredients';

export const migrations = [
  {
    up: migration_20260709_190457_initial_schema.up,
    down: migration_20260709_190457_initial_schema.down,
    name: '20260709_190457_initial_schema',
  },
  {
    up: migration_20260710_185911_member_days_expand.up,
    down: migration_20260710_185911_member_days_expand.down,
    name: '20260710_185911_member_days_expand',
  },
  {
    up: migration_20260711_134328_household_days_contract.up,
    down: migration_20260711_134328_household_days_contract.down,
    name: '20260711_134328_household_days_contract',
  },
  {
    up: migration_20260713_154314_grams_per_serving.up,
    down: migration_20260713_154314_grams_per_serving.down,
    name: '20260713_154314_grams_per_serving',
  },
  {
    up: migration_20260715_192631_barcode_and_roles.up,
    down: migration_20260715_192631_barcode_and_roles.down,
    name: '20260715_192631_barcode_and_roles',
  },
  {
    up: migration_20260803_185712_food_allergens.up,
    down: migration_20260803_185712_food_allergens.down,
    name: '20260803_185712_food_allergens',
  },
  {
    up: migration_20260911_201832_scans.up,
    down: migration_20260911_201832_scans.down,
    name: '20260911_201832_scans',
  },
  {
    up: migration_20261223_222713_calorie_tracking_mode.up,
    down: migration_20261223_222713_calorie_tracking_mode.down,
    name: '20261223_222713_calorie_tracking_mode',
  },
  {
    up: migration_20261224_014301_quick_entries.up,
    down: migration_20261224_014301_quick_entries.down,
    name: '20261224_014301_quick_entries',
  },
  {
    up: migration_20261224_150617_weight_tracker.up,
    down: migration_20261224_150617_weight_tracker.down,
    name: '20261224_150617_weight_tracker',
  },
  {
    up: migration_20261224_192610_health_sync.up,
    down: migration_20261224_192610_health_sync.down,
    name: '20261224_192610_health_sync',
  },
  {
    up: migration_20261224_203925_daily_health_totals.up,
    down: migration_20261224_203925_daily_health_totals.down,
    name: '20261224_203925_daily_health_totals',
  },
  {
    up: migration_20270101_215814_clear_hidden_ingredients.up,
    down: migration_20270101_215814_clear_hidden_ingredients.down,
    name: '20270101_215814_clear_hidden_ingredients'
  },
];
