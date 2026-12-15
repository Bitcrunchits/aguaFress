import { StockAdjustmentOperation, type AdjustStockItem, type AdjustStockRequest, type AdjustStockRequestV2 } from '@agua/contracts';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class AdjustStockItemDto implements AdjustStockItem {
  @IsUUID()
  productoId!: string;

  @IsInt()
  @Min(1)
  cantidad!: number;
}

export class AdjustStockDto implements AdjustStockRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AdjustStockItemDto)
  items!: AdjustStockItemDto[];
}

export class AdjustStockV2Dto extends AdjustStockDto implements AdjustStockRequestV2 {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  idempotencyKey!: string;

  @IsEnum(StockAdjustmentOperation)
  operation!: StockAdjustmentOperation;
}
