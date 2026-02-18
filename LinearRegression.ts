import { RegressionUtils } from "./RegressionUtils";

export class LinearRegression extends RegressionUtils {
  private meanY: number;
  private meanX: number;
  private x: number[];
  private y: number[];
  private xDeviation: number;
  private yDeviation: number;

  m: number;
  b: number;

  constructor(data: { x: string[]; y: number[] }) {
    super();
    this.y = data.y;
    this.x = this.convertToHoursSinceStart(data.x);

    const yLength = this.y.length;
    const xLength = this.x.length;

    this.meanY = this.y.reduce((acc, val) => acc + val, 0) / yLength;
    this.meanX = this.x.reduce((acc, val) => acc + val, 0) / xLength;

    this.xDeviation = this.calculateStandardDeviation(this.x);
    this.yDeviation = this.calculateStandardDeviation(this.y);

    const correlation = this.calculateCorrelation();
    this.m = (this.yDeviation / this.xDeviation) * correlation;
    this.b = -(this.yDeviation / this.xDeviation) * correlation * this.meanX + this.meanY;
  }
  
  getApproximateValues(): Array<number> {
    return this.x.map((xVal) => this.m * xVal + this.b);
  }

  calculateCovariance(): number {
    var covariance = 0;
    var len = this.x.length;
    for (var i = 0; i < len; i++) {
      covariance += (this.x[i] - this.meanX) * (this.y[i] - this.meanY);
    }
    return covariance / (len - 1);
  }

  calculateCorrelation(): number {
    return this.calculateCovariance() / (this.xDeviation * this.yDeviation);
  }

  calculateStandardDeviation(values: number[]): number {
    const mean = values.reduce((acc, val) => acc + val, 0) / values.length;
    const squaredDiffs = values.map((val) => Math.pow(val - mean, 2));
    const variance =
      squaredDiffs.reduce((acc, val) => acc + val, 0) / (values.length - 1);
    return Math.sqrt(variance);
  }
}
