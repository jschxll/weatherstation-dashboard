export class RegressionUtils {
  
  convertToHoursSinceStart(timestamps: string[]): Array<number> {
    const startTime = new Date(timestamps[0]).getTime();
    return timestamps.map((ts) => (new Date(ts).getTime() - startTime) / (1000 * 60 * 60));
  }

  meanSquaredError(predData: Array<number>, observedData: Array<number>) {
    if (predData.length != observedData.length) return;
    var mse = 0;
    for (let i = 0; i < predData.length; i++) {
      mse += Math.pow(observedData[i] - predData[i], 2);
    }
    mse /= predData.length;
    return mse;
  }
}