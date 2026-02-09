import { BadRequestException, forwardRef, Inject, Injectable, NotFoundException, Scope } from '@nestjs/common';
import { Repository, In, DataSource } from 'typeorm';

// Entidades que farão parte do esquema do tenant (clientConnection)
import { Quote } from './quote.entity';
import { QuoteProduct } from '../quote-product/quoteProduct.entity';
import { ClientProduct } from '../products/product.entity';

// Entidade que faz parte do banco de dados 'stock' (stockConnection)
import { StockProduct } from 'src/stock/products/product.entity';

// Outros módulos e DTOs
// Importa o QuoteResponseDto e QuoteProductResponseDto se estiverem em arquivos separados,
// ou defina-os aqui para demonstração.
// Por clareza, vou defini-los aqui. Em um projeto real, você os moveria para um arquivo DTO.

// ==============================================================================
// DTOs de Resposta (Assumidos para refletir a estrutura atual da Entidade Quote/QuoteProduct)
// Em um projeto real, estes estariam em 'quotes/dto/quote-response.dto.ts' ou similar.
export class QuoteProductResponseDto {
  productId: number;
  sourceId: number | null; // <<-- CORREÇÃO AQUI: Alterado para number | null
  amount: number;
  gtin: string | null;
  description: string;
  sourceData: string;
  IsFractionalUnit: boolean; // Adicionado
}

export class QuoteResponseDto {
  id: number;
  description: string;
  company: Company | null;
  expectedStart: number; // Timestamp em milissegundos
  expectedEnd: number;   // Timestamp em milissegundos
  tagsName: string[]; // Adicionado
  selectedRepresentativesIds: string[]; // Adicionado
  productList: QuoteProduct[];
  createdAt: number; // Timestamp em milissegundos
  updatedAt: number; // Timestamp em milissegundos
}
// ==============================================================================


import { QuotedService } from '../quoted/quoted.service';

// Para injeção de request scope
import { Request } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import { REQUEST } from '@nestjs/core';
import { REQUEST_CONTEXT_KEY } from 'src/common/interceptors/tenant.interceptor';
import { Company } from 'src/stock/company/company.entity';

@Injectable({ scope: Scope.REQUEST })
export class QuotesService {
  private _quotesRepository: Repository<Quote>;
  private _quoteProductRepository: Repository<QuoteProduct>;
  private _clientProductRepository: Repository<ClientProduct>;

  constructor(
    @Inject(REQUEST) private request: Request,

    @InjectRepository(Company, 'stockConnection')
  private companiesRepository: Repository<Company>,

    @InjectRepository(StockProduct, 'stockConnection')
    private readonly stockProductRepository: Repository<StockProduct>,

    @Inject(forwardRef(() => QuotedService))
    private readonly quotedService: QuotedService,
  ) {
    console.log(`[QuotesService] Construtor inicializado. Repositórios de tenant serão obtidos sob demanda.`);
  }

  // --- Getters para Repositórios de Tenant ---
  private get quotesRepository(): Repository<Quote> {
    if (!this._quotesRepository) {
      const requestContext = (this.request as any)[REQUEST_CONTEXT_KEY];
      if (!requestContext || !requestContext.queryRunner || !requestContext.queryRunner.manager) {
        throw new Error('Repositório de Quote não pode ser inicializado. O TenantInterceptor pode não ter aplicado o contexto da requisição.');
      }
      this._quotesRepository = requestContext.queryRunner.manager.getRepository(Quote);
      console.log(`[QuotesService] _quotesRepository inicializado.`);
    }
    return this._quotesRepository;
  }

  private get quoteProductRepository(): Repository<QuoteProduct> {
    if (!this._quoteProductRepository) {
      const requestContext = (this.request as any)[REQUEST_CONTEXT_KEY];
      if (!requestContext || !requestContext.queryRunner || !requestContext.queryRunner.manager) {
        throw new Error('Repositório de QuoteProduct não pode ser inicializado. O TenantInterceptor pode não ter aplicado o contexto da requisição.');
      }
      this._quoteProductRepository = requestContext.queryRunner.manager.getRepository(QuoteProduct);
      console.log(`[QuotesService] _quoteProductRepository inicializado.`);
    }
    return this._quoteProductRepository;
  }

  private get clientProductRepository(): Repository<ClientProduct> {
    if (!this._clientProductRepository) {
      const requestContext = (this.request as any)[REQUEST_CONTEXT_KEY];
      if (!requestContext || !requestContext.queryRunner || !requestContext.queryRunner.manager) {
        throw new Error('Repositório de ClientProduct não pode ser inicializado. O TenantInterceptor pode não ter aplicado o contexto da requisição.');
      }
      this._clientProductRepository = requestContext.queryRunner.manager.getRepository(ClientProduct);
      console.log(`[QuotesService] _clientProductRepository inicializado.`);
    }
    return this._clientProductRepository;
  }

  // --- Métodos de Serviço ---

  async createQuote(data: Partial<Quote>): Promise<Quote> {
    if (data.id !== undefined && data.id !== null) {
      throw new BadRequestException(`Não é possível criar uma cotação com o ID definido: ${data.id}.`);
    }

    // `expectedStart` e `expectedEnd` já são números (milissegundos) vindos do frontend
    // e o TypeORM com 'bigint' deve persistir como número diretamente.
    // As colunas createdAt e updatedAt são gerenciadas automaticamente.

    // Criar a Quote com os novos campos e sem os produtos inicialmente
    const newQuote = this.quotesRepository.create({
      description: data.description,
      companyId: data.companyId,
      expectedStart: data.expectedStart,
      expectedEnd: data.expectedEnd,
      tagsName: data.tagsName, // Inclui tagsName
      selectedRepresentativesIds: data.selectedRepresentativesIds, // Inclui selectedRepresentativesIds
      productList: [] // productList é adicionado separadamente
    });
    const savedQuote = await this.quotesRepository.save(newQuote);

    // Verifica se há produtos para adicionar ao relacionamento
    if (data.productList && data.productList.length > 0) {
      const quoteProducts = data.productList.map((product: any) => {
        return {
          quoteId: savedQuote.id,
          productId: product.id,
          sourceData: product.sourceData,
          description: product.description,
          gtin: product.gtin,
          amount: product.amount,
          IsFractionalUnit: product.IsFractionalUnit, // Adicionado IsFractionalUnit
        };
      });

      // Salva os produtos relacionados na tabela de relacionamento `quote_products`
      await this.quoteProductRepository.save(quoteProducts);
    }

    // Recarregar a Quote com os produtos relacionados
    const finalQuote = await this.quotesRepository.findOne({
      where: { id: savedQuote.id },
      relations: ['productList'],
    });

    if (!finalQuote) {
      throw new NotFoundException(`Cotação com ID ${savedQuote.id} não encontrada após criação.`);
    }

    return finalQuote;
  }

  async updateQuote(data: Partial<Quote>): Promise<Quote> {
    if (!data.id) {
      throw new BadRequestException(`O ID é obrigatório para atualizar uma cotação.`);
    }

    // Busca a cotação existente com os produtos relacionados
    const existingQuote = await this.quotesRepository.findOne({
      where: { id: data.id },
      relations: ['productList'],
    });

    if (!existingQuote) {
      throw new NotFoundException(`Cotação com o ID ${data.id} não encontrada.`);
    }

    // Merge os dados atualizados com a cotação existente
    // TypeORM lida com 'bigint' e 'Date' automaticamente a partir dos tipos da entidade
    const updatedQuote = this.quotesRepository.merge(existingQuote, {
      description: data.description,
      companyId: data.companyId,
      expectedStart: data.expectedStart,
      expectedEnd: data.expectedEnd,
      tagsName: data.tagsName, // Inclui tagsName
      selectedRepresentativesIds: data.selectedRepresentativesIds, // Inclui selectedRepresentativesIds
      // createdAt e updatedAt são gerenciados automaticamente pelo TypeORM
    });

    const savedQuote = await this.quotesRepository.save(updatedQuote);

    // Atualiza os produtos relacionados
    if (data.productList !== undefined) { // Permite que a lista seja vazia para limpar produtos
      // Remove os produtos antigos antes de adicionar os novos
      await this.quoteProductRepository.delete({ quoteId: savedQuote.id });

      if (data.productList.length > 0) {
        const quoteProducts = data.productList.map((product: any) => ({
          quoteId: savedQuote.id,
          productId: product.id,
          sourceData: product.sourceData,
          description: product.description,
          gtin: product.gtin,
          amount: product.amount,
          IsFractionalUnit: product.IsFractionalUnit, // Adicionado IsFractionalUnit
        }));

        // Salva os novos produtos na tabela de relacionamento
        await this.quoteProductRepository.save(quoteProducts);
      }
    }

    // Recarregar a Quote com os produtos relacionados
    const finalQuote = await this.quotesRepository.findOne({
      where: { id: savedQuote.id },
      relations: ['productList'],
    });

    if (!finalQuote) {
      throw new NotFoundException(`Cotação com ID ${savedQuote.id} não encontrada após atualização.`);
    }

    return finalQuote;
  }

  async getQuote(id: number): Promise<QuoteResponseDto | null> {
    const quote = await this.quotesRepository.findOne({
      where: { id },
      relations: ['productList'],
    });

    if (!quote) return null;
    
    const company = await this.companiesRepository.findOneBy({ id: quote.companyId });
    
    return {
      id: quote.id,
      description: quote.description,
      company: company || null,
      expectedStart: quote.expectedStart,
      expectedEnd: quote.expectedEnd,
      tagsName: quote.tagsName,
      selectedRepresentativesIds: quote.selectedRepresentativesIds,
      productList: quote.productList,
      createdAt: quote.createdAt.getTime(),
      updatedAt: quote.updatedAt.getTime(),
    };

    /*

    // Obtém os IDs dos produtos agrupados por tipo (stock ou client)
    const productIdsStock = quote.productList
      .filter(p => p.sourceData === 'stock')
      .map(p => p.productId);

    const productIdsClient = quote.productList
      .filter(p => p.sourceData === 'client')
      .map(p => p.productId);

    // Busca os produtos em suas respectivas conexões
    const stockProducts = productIdsStock.length > 0
      ? await this.stockProductRepository.find({ where: { id: In(productIdsStock) }, select: ['id', 'gtin', 'description'] })
      : [];

    const clientProducts = productIdsClient.length > 0
      ? await this.clientProductRepository.find({ where: { id: In(productIdsClient) }, select: ['id', 'sourceId', 'gtin', 'description'] })
      : [];

    // Indexa os produtos pelo ID para facilitar a busca
    const stockProductsMap = new Map(stockProducts.map(product => [product.id, product]));
    const clientProductsMap = new Map(clientProducts.map(product => [product.id, product]));

    // Type Guard para verificar se um produto é do tipo client
    function isClientProduct(product: any): product is ClientProduct {
      return 'sourceId' in product;
    }

    return {
      id: quote.id,
      description: quote.description,
      companyId: quote.companyId,
      expectedStart: quote.expectedStart, // Já é timestamp em ms
      expectedEnd: quote.expectedEnd,     // Já é timestamp em ms
      tagsName: quote.tagsName, // Adicionado
      selectedRepresentativesIds: quote.selectedRepresentativesIds, // Adicionado
      productList: quote.productList.map(p => {
        const productData = p.sourceData === 'stock'
          ? stockProductsMap.get(p.productId)
          : clientProductsMap.get(p.productId);

        // Se o produto não foi encontrado (e.g., é um produto manual ou temporário não enriquecido por IDs reais)
        // Usamos as informações diretamente do QuoteProduct
        if (!productData) {
            return {
                productId: p.productId, // Pode ser um ID temporário aqui
                sourceId: p.sourceId || null,
                amount: p.amount,
                gtin: p.gtin || null,
                description: p.description,
                sourceData: p.sourceData,
                IsFractionalUnit: p.IsFractionalUnit // Mantém IsFractionalUnit
            };
        }

        return {
          productId: productData.id,
          sourceId: isClientProduct(productData) ? productData.sourceId : null,
          amount: p.amount,
          gtin: productData.gtin,
          description: productData.description,
          sourceData: p.sourceData,
          IsFractionalUnit: p.IsFractionalUnit, // Adicionado IsFractionalUnit
        };
      }).filter(product => product !== null),
      createdAt: quote.createdAt.getTime(), // Convertendo Date para timestamp em ms
      updatedAt: quote.updatedAt.getTime(), // Convertendo Date para timestamp em ms
    }; */
  }

  async findAll(): Promise<QuoteResponseDto[]> {
    const quotes = await this.quotesRepository.find({ relations: ['productList'] });
/*
    // Obtém os IDs dos produtos agrupados por tipo (stock ou client)
    const productIdsStock = quotes.flatMap(quote =>
      quote.productList.filter(p => p.sourceData === 'stock').map(p => p.productId)
    );

    const productIdsClient = quotes.flatMap(quote =>
      quote.productList.filter(p => p.sourceData === 'client').map(p => p.productId)
    );

    // Busca os produtos em suas respectivas conexões
    const stockProducts = productIdsStock.length > 0
      ? await this.stockProductRepository.find({ where: { id: In(productIdsStock) }, select: ['id', 'gtin', 'description'] })
      : [];

    const clientProducts = productIdsClient.length > 0
      ? await this.clientProductRepository.find({ where: { id: In(productIdsClient) }, select: ['id', 'sourceId', 'gtin', 'description'] })
      : [];

    // Indexa os produtos pelo ID para facilitar a busca
    const stockProductsMap = new Map(stockProducts.map(product => [product.id, product]));
    const clientProductsMap = new Map(clientProducts.map(product => [product.id, product]));

    // Type Guard para verificar se um produto é do tipo client
    function isClientProduct(product: any): product is ClientProduct {
      return 'sourceId' in product;
    }
*/
    return quotes.map(quote => ({
      id: quote.id,
      description: quote.description,
      company: quote.company,
      expectedStart: quote.expectedStart,
      expectedEnd: quote.expectedEnd,
      tagsName: quote.tagsName, // Adicionado
      selectedRepresentativesIds: quote.selectedRepresentativesIds, // Adicionado
      productList: quote.productList.map(p => {
        const productData = p.sourceData === 'stock'
          ? stockProductsMap.get(p.productId)
          : clientProductsMap.get(p.productId);

        // Se o produto não foi encontrado (e.g., é um produto manual ou temporário não enriquecido por IDs reais)
        // Usamos as informações diretamente do QuoteProduct
        if (!productData) {
            return {
                productId: p.productId, // Pode ser um ID temporário aqui
                sourceId: p.sourceId || null,
                amount: p.amount,
                gtin: p.gtin || null,
                description: p.description,
                sourceData: p.sourceData,
                IsFractionalUnit: p.IsFractionalUnit // Mantém IsFractionalUnit
            };
        }

        return {
          productId: productData.id,
          sourceId: isClientProduct(productData) ? productData.sourceId : null,
          amount: p.amount,
          gtin: productData.gtin,
          description: productData.description,
          sourceData: p.sourceData,
          IsFractionalUnit: p.IsFractionalUnit, // Adicionado IsFractionalUnit
        };
      }).filter(product => product !== null),
      createdAt: quote.createdAt.getTime(),
      updatedAt: quote.updatedAt.getTime(),
    }));
  }

  async getMinimalQuotes(): Promise<{
    id: number;
    description: string;
    company: { id: string; companyName: string; cnpj: string }; // Ajustado para objeto
    expectedStart: number;
    expectedEnd: number;
    sizeProductList: number;
    tagsName: string[]; // Adicionado
    selectedRepresentativesIds: string[]; // Adicionado
    createdAt: number;
    updatedAt: number;
  }[]> {
    const quotes = await this.quotesRepository.find({ relations: ['productList'] });

    return quotes.map((quote) => ({
      id: quote.id,
      description: quote.description,
      company: quote.company || null, // Retorna o objeto completo
      expectedStart: quote.expectedStart,
      expectedEnd: quote.expectedEnd,
      sizeProductList: quote.productList?.length || 0,
      tagsName: quote.tagsName, // Adicionado
      selectedRepresentativesIds: quote.selectedRepresentativesIds, // Adicionado
      createdAt: quote.createdAt.getTime(),
      updatedAt: quote.updatedAt.getTime(),
    }));
  }

  async getMinimalQuotesByIdList(ids: number[]): Promise<{
    id: number;
    description: string;
    company: { id: string; companyName: string; cnpj: string }; // Ajustado para objeto
    expectedStart: number;
    expectedEnd: number;
    sizeProductList: number;
    tagsName: string[]; // Adicionado
    selectedRepresentativesIds: string[]; // Adicionado
    createdAt: number;
    updatedAt: number;
  }[]> {
    const quotes = await this.quotesRepository.find({
      where: { id: In(ids) },
      relations: ['productList'],
    });

    return quotes.map((quote) => ({
      id: quote.id,
      description: quote.description,
      company: quote.company, // Retorna o objeto completo
      expectedStart: quote.expectedStart,
      expectedEnd: quote.expectedEnd,
      sizeProductList: quote.productList?.length || 0,
      tagsName: quote.tagsName, // Adicionado
      selectedRepresentativesIds: quote.selectedRepresentativesIds, // Adicionado
      createdAt: quote.createdAt.getTime(),
      updatedAt: quote.updatedAt.getTime(),
    }));
  }

  async deleteQuote(id: number): Promise<void> {
    const quote = await this.quotesRepository.findOne({ where: { id } });
    if (!quote) {
      throw new NotFoundException(`Quote with ID ${id} not found`);
    }

    await this.quoteProductRepository.delete({ quoteId: id });
    await this.quotedService.removeByQuoteId(id);

    await this.quotesRepository.delete(id);
  }

  async quoteExists(id: number): Promise<boolean> {
    const count = await this.quotesRepository.count({ where: { id } });
    return count > 0;
  }
}
