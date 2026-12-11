import { Module } from '@nestjs/common';
import { ProductStockService } from './product-stock.service';

@Module({
  providers: [ProductStockService],
  exports: [ProductStockService],
})
export class StockModule {}