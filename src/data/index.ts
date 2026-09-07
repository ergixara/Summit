/**
 * Data layer exports and type definitions for Aether Performance.
 */

import { DemoDataProvider } from './DemoDataProvider';
import { DataProvider } from './DataProvider';

export * from './types';
export * from './DataProvider';
export * from './DemoDataProvider';

// Export a single configured instance of the data provider
export const dataProvider: DataProvider = new DemoDataProvider();
