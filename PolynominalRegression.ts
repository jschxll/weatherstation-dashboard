import { RegressionUtils } from "./RegressionUtils";
import {
  matrix,
  transpose,
  multiply,
  inv,
  MathArray,
  MathNumericType,
} from "mathjs";

export class PolynominalRegression extends RegressionUtils {
  x: number[];
  y: number[];
  coefficients: MathArray<MathNumericType>;
  bestPredictions: number[] | undefined;

  constructor(data: { x: string[]; y: number[] }) {
    super();

    this.x = this.convertToHoursSinceStart(data.x);
    this.y = data.y;

    const regressionResults = this.regress();
    this.coefficients = regressionResults.coefficients;
    this.bestPredictions = regressionResults.predictions;
  }

  getApproximateValues() {
    return this.bestPredictions;
  }

  regress(): { coefficients: number[]; predictions: number[] } {
    const degrees = 7;

    var bestPredicitions: number[];
    var bestMse = Infinity;
    var beta;
    for (let k = 1; k <= degrees; k++) {
      beta = this.getCoefficients(k);
      const betaValues = beta.valueOf();
      const predictions = new Array<number>();

      for (var xVal of this.x) {
        var i = 0;

        for (let j = 0; j < betaValues.length; j++) {
          i += Number(betaValues[j]) * Math.pow(xVal, j);
        }
        predictions.push(i);
      }

      const currentMse = this.meanSquaredError(predictions, this.y)!;
      if (currentMse < bestMse) {
        bestMse = currentMse;
        bestPredicitions = predictions;

        let betaArray: number[] = [];
        beta.forEach((val: number) => betaArray.push(val));
      }
    }
    return {
      coefficients: beta!.valueOf() as number[],
      predictions: bestPredicitions,
    };
  }

  getCoefficients(degree: number) {
    const yVector = matrix(this.y);
    const xMatrix = this.x.map((xi) => {
      var row = [];
      for (let j = 0; j < degree; j++) {
        row.push(Math.pow(xi, j));
      }
      return row;
    });

    const xt = transpose(xMatrix);
    const xtx = multiply(xt, xMatrix);
    const xty = multiply(xt, yVector);
    const beta = multiply(inv(xtx), xty);

    return beta;
  }
}
