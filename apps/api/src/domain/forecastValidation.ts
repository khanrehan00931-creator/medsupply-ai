import type {
  ConsumptionRecord,
  ForecastValidationMethod,
  ForecastValidationMetrics,
  ForecastValidationReport,
  MedicineForecastValidation,
  MedicineProfile
} from "@medsupply/contracts";
import { calculateDemandForecast } from "./supplyPlan.js";

const TRAINING_FRACTION = 0.8;
const METHODS: ForecastValidationMethod[] = [
  "moving-average",
  "weighted-moving-average",
  "last-observation"
];

export interface BacktestPoint {
  date: string;
  trainingThroughDate: string | null;
  actual: number;
  movingAveragePrediction: number;
  weightedMovingAveragePrediction: number;
  lastObservationPrediction: number;
}

export interface SeriesBacktest {
  trainingObservations: number;
  points: BacktestPoint[];
}

interface ErrorAccumulator {
  actuals: number[];
  predictions: number[];
}

type MethodAccumulators = Record<ForecastValidationMethod, ErrorAccumulator>;

function newAccumulators(): MethodAccumulators {
  return {
    "moving-average": { actuals: [], predictions: [] },
    "weighted-moving-average": { actuals: [], predictions: [] },
    "last-observation": { actuals: [], predictions: [] }
  };
}

function rounded(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateForecastErrorMetrics(
  method: ForecastValidationMethod,
  actuals: number[],
  predictions: number[]
): ForecastValidationMetrics {
  if (actuals.length !== predictions.length) {
    throw new RangeError("Actual and predicted observations must have equal lengths.");
  }

  const absoluteError = actuals.reduce((sum, actual, index) => sum + Math.abs(actual - predictions[index]), 0);
  const actualUnits = actuals.reduce((sum, actual) => sum + actual, 0);
  return {
    method,
    maeUnits: actuals.length > 0 ? rounded(absoluteError / actuals.length) : null,
    wapePercent: actualUnits > 0 ? rounded(absoluteError / actualUnits * 100) : null,
    actualUnits: rounded(actualUnits),
    observationCount: actuals.length
  };
}

export function backtestSeries(records: ConsumptionRecord[]): SeriesBacktest {
  const chronological = [...records].sort((left, right) => left.date.localeCompare(right.date));
  const splitIndex = Math.floor(chronological.length * TRAINING_FRACTION);
  const points: BacktestPoint[] = [];

  for (let index = splitIndex; index < chronological.length; index += 1) {
    const trainingHistory = chronological.slice(0, index);
    const previousObservation = trainingHistory[trainingHistory.length - 1];
    const forecast = calculateDemandForecast(trainingHistory);
    const heldOut = chronological[index];
    points.push({
      date: heldOut.date,
      trainingThroughDate: previousObservation?.date ?? null,
      actual: heldOut.units,
      movingAveragePrediction: forecast.movingAverage,
      weightedMovingAveragePrediction: forecast.weightedMovingAverage,
      lastObservationPrediction: previousObservation?.units ?? 0
    });
  }

  return { trainingObservations: splitIndex, points };
}

function addPoint(accumulators: MethodAccumulators, point: BacktestPoint): void {
  const predictions: Record<ForecastValidationMethod, number> = {
    "moving-average": point.movingAveragePrediction,
    "weighted-moving-average": point.weightedMovingAveragePrediction,
    "last-observation": point.lastObservationPrediction
  };
  for (const method of METHODS) {
    accumulators[method].actuals.push(point.actual);
    accumulators[method].predictions.push(predictions[method]);
  }
}

function metricsFor(accumulators: MethodAccumulators): ForecastValidationMetrics[] {
  return METHODS.map((method) => calculateForecastErrorMetrics(
    method,
    accumulators[method].actuals,
    accumulators[method].predictions
  ));
}

function dateBounds(points: BacktestPoint[]): { start: string | null; end: string | null } {
  const dates = points.map((point) => point.date).sort();
  return { start: dates[0] ?? null, end: dates[dates.length - 1] ?? null };
}

export function validateForecasts(records: ConsumptionRecord[], medicines: MedicineProfile[] = []): ForecastValidationReport {
  const seriesByFacilityMedicine = new Map<string, ConsumptionRecord[]>();
  for (const record of records) {
    const key = `${record.facilityId}:${record.medicineId}`;
    const series = seriesByFacilityMedicine.get(key) ?? [];
    series.push(record);
    seriesByFacilityMedicine.set(key, series);
  }

  const historyDates = [...new Set(records.map((record) => record.date))].sort();
  const historySplitIndex = Math.floor(historyDates.length * TRAINING_FRACTION);
  const overallAccumulators = newAccumulators();
  const medicineAccumulators = new Map<string, MethodAccumulators>();
  const medicineSeriesCount = new Map<string, number>();
  const medicineTrainingObservations = new Map<string, number>();
  const medicinePoints = new Map<string, BacktestPoint[]>();
  const medicineNames = new Map(medicines.map((medicine) => [medicine.id, medicine.name]));
  let trainingObservations = 0;
  const allPoints: BacktestPoint[] = [];

  for (const series of seriesByFacilityMedicine.values()) {
    const medicineId = series[0].medicineId;
    const backtest = backtestSeries(series);
    const accumulators = medicineAccumulators.get(medicineId) ?? newAccumulators();
    medicineAccumulators.set(medicineId, accumulators);
    medicineSeriesCount.set(medicineId, (medicineSeriesCount.get(medicineId) ?? 0) + 1);
    medicineTrainingObservations.set(medicineId, (medicineTrainingObservations.get(medicineId) ?? 0) + backtest.trainingObservations);
    trainingObservations += backtest.trainingObservations;
    const pointsForMedicine = medicinePoints.get(medicineId) ?? [];

    for (const point of backtest.points) {
      addPoint(overallAccumulators, point);
      addPoint(accumulators, point);
      allPoints.push(point);
      pointsForMedicine.push(point);
    }
    medicinePoints.set(medicineId, pointsForMedicine);
  }

  const byMedicine: MedicineForecastValidation[] = [...medicineAccumulators.entries()]
    .map(([medicineId, accumulators]) => {
      const points = medicinePoints.get(medicineId) ?? [];
      const bounds = dateBounds(points);
      return {
        medicineId,
        medicineName: medicineNames.get(medicineId) ?? medicineId,
        facilitySeries: medicineSeriesCount.get(medicineId) ?? 0,
        trainingObservations: medicineTrainingObservations.get(medicineId) ?? 0,
        observationCount: points.length,
        evaluationStartDate: bounds.start,
        evaluationEndDate: bounds.end,
        metrics: metricsFor(accumulators)
      };
    })
    .sort((left, right) => left.medicineName.localeCompare(right.medicineName));

  const evaluationBounds = dateBounds(allPoints);
  return {
    evaluationMethod: "chronological-rolling-one-step",
    dataLabel: "synthetic",
    historyStartDate: historyDates[0] ?? null,
    historyEndDate: historyDates[historyDates.length - 1] ?? null,
    trainingDays: historySplitIndex,
    heldOutDays: historyDates.length - historySplitIndex,
    trainingObservations,
    observationCount: allPoints.length,
    evaluationStartDate: evaluationBounds.start,
    evaluationEndDate: evaluationBounds.end,
    overall: metricsFor(overallAccumulators),
    byMedicine
  };
}