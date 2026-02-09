import { Client, LocalAuth, ClientInfo } from 'whatsapp-web.js';
import { ChannelUsers } from './whatsApp.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as dotenv from 'dotenv';
dotenv.config();
import * as fs from 'fs';
import * as path from 'path';

interface ClientData {
  client: Client;
  authenticated: boolean;
  phoneNumber?: string;
  qrCode?: string;
  createdAt: Date;
}

export class WhatsAppService {
  private clients: Map<string, ClientData> = new Map();
  private monitoringInterval: NodeJS.Timeout | null = null;
  private readonly MAX_RECONNECTION_ATTEMPTS = 2; // Número máximo de tentativas de reconexão
  private readonly authPathBase: string; // Adicionado para garantir que o caminho base exista

  constructor(
    @InjectRepository(ChannelUsers, 'stockConnection')
    private readonly channelUsersRepository: Repository<ChannelUsers>,
  ) {
    // Validação da variável de ambiente WWBJS_AUTH_PATH
    const authPathEnv = process.env.WWEBJS_AUTH_PATH;
    if (!authPathEnv) {
      console.error('❌ ERRO: A variável de ambiente WWBJS_AUTH_PATH não está definida.');
      console.error('Por favor, adicione WWBJS_AUTH_PATH ao seu arquivo .env (ex: WWBJS_AUTH_PATH=./.wwebjs_auth).');
      process.exit(1); // Encerra a aplicação se a variável crítica não estiver definida
    }
    this.authPathBase = authPathEnv; // Atribui o valor validado à propriedade da classe

    this.initializeClientsFromAuthPath(); // Nova rotina de inicialização
    //this.startClientMonitoring();
  }

  async createClientInstance(clientId: string): Promise<Client | null> {
    //console.log(`🛠 Criando instância do cliente ${clientId}...`);

    if (!clientId || clientId === undefined) return null;

    try {
      // Usa a propriedade validada authPathBase
      const authPath = `${this.authPathBase}/session-${clientId}`;

      if (!fs.existsSync(authPath)) {
        fs.mkdirSync(authPath, { recursive: true });
        //console.log(`🗂 Diretório de sessão criado para cliente ${clientId}.`);
      }

      const client = new Client({
        puppeteer: {
          executablePath: process.env.PUPPETEER_EXECUTABLE_PATH, // Considere validar esta também, se for crítica
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-extensions',
            '--disable-background-networking',
            '--disable-sync',
            '--disable-translate',
          ],
        },
        // Usa a propriedade validada authPathBase
        authStrategy: new LocalAuth({ clientId, dataPath: this.authPathBase }),
      });

      this.clients.set(clientId, {
        client,
        authenticated: false,
        phoneNumber: undefined,
        qrCode: undefined,
        createdAt: new Date(),
      });

      //console.log(`✅ Cliente ${clientId} criado e salvo no Map.`);
      return client;
    } catch (error: any) {
      console.error(`❌ Erro ao criar cliente ${clientId}:`, error.message);
      return null;
    }
  }

  async removeClientInstance(clientId: string): Promise<boolean> {
    //console.log(`🗑 Removendo cliente ${clientId}...`);
    if (!clientId || clientId === undefined) return false;

    const clientData = this.clients.get(clientId);
    if (!clientData) {
      console.warn(`⚠️ Cliente ${clientId} não encontrado ou já removido.`);
      return false;
    }
    try {
      if (clientData.authenticated) {
        //console.log(`🔌 Cliente ${clientId} está autenticado. Desconectando...`);
        await clientData.client.destroy();
      } else {
        //console.log(`⚠️ Cliente ${clientId} não autenticado. Pulando desconexão.`);
      }
      this.clients.delete(clientId);
      //console.log(`✅ Cliente ${clientId} removido do Map.`);

      // Usa a propriedade validada authPathBase
      const authPath = `${this.authPathBase}/session-${clientId}`;
      if (fs.existsSync(authPath)) {
        fs.rmSync(authPath, { recursive: true, force: true });
        //console.log(`🗑 Diretório de sessão removido para cliente ${clientId}.`);
      }

      // Remover a entrada do banco de dados ao remover a instância do cliente
      await this.removeChannelUser(clientId);

      return true;
    } catch (error: any) {
      console.error(`❌ Erro ao remover cliente ${clientId}:`, error.message);
      return false;
    }
  }

  async generateQrCode(clientId: string): Promise<string | null> {
    //console.log(`🔄 Solicitando QR Code para cliente ${clientId}...`);

        if (!clientId || clientId === undefined) return null;

    let clientData = this.clients.get(clientId);

    if (!clientData) {
      console.warn(`⚠️ Cliente ${clientId} não encontrado no Map. Criando nova instância...`);
      const client = await this.createClientInstance(clientId);

      if (!client) {
        console.error(`❌ Falha ao criar cliente ${clientId}. Não foi possível gerar QR Code.`);
        return null;
      }
      clientData = { client, authenticated: false, phoneNumber: undefined, qrCode: undefined, createdAt: new Date() };
      this.clients.set(clientId, clientData);
    } else if (clientData.authenticated) {
      //console.log(`ℹ️ Cliente ${clientId} já está autenticado. Não é necessário gerar QR Code para login.`);
      return null;
    } else {
      //console.log(`🧹 Cliente ${clientId} existe mas não autenticado. Tentando limpar e gerar novo QR...`);

      try {
        if (clientData.client.pupBrowser && clientData.client.pupBrowser.isConnected()) {
          //console.log(`🔌 Cliente ${clientId}: Navegador ainda conectado. Destruindo...`);
          await clientData.client.destroy();
        } else {
          //console.log(`ℹ️ Cliente ${clientId}: Navegador não conectado ou já fechado.`);
        }
        await this.removeClientInstance(clientId); // Remove a instância antiga e o diretório de sessão
      } catch (destroyError: any) {
        console.warn(`⚠️ Erro ao tentar destruir cliente ${clientId} antes de recriar:`, destroyError.message);
      }

      //console.log(`♻️ Recriando instância do cliente ${clientId} para novo QR...`);
      const newClient = await this.createClientInstance(clientId);

      if (!newClient) {
        console.error(`❌ Falha ao recriar cliente ${clientId}. Não foi possível gerar QR Code.`);
        return null;
      }
      // Garante que clientData aponta para a nova instância e seus dados iniciais
      clientData = { client: newClient, authenticated: false, phoneNumber: undefined, qrCode: undefined, createdAt: new Date() };
      this.clients.set(clientId, clientData);
    }

    return new Promise((resolve, reject) => {
      let qrCodeResolved = false;
      let authResolved = false;
      let qrCodeTimeout: NodeJS.Timeout;
      let authTimeout: NodeJS.Timeout;

      const currentClientData = this.clients.get(clientId);

      if (!currentClientData) {
        console.error(`❌ ClientData para ${clientId} não encontrado durante a geração do QR.`);
        // Rejeita a promise com null para indicar falha
        return resolve(null); // Resolve com null em vez de reject, para consistência com o retorno da função
      }

      const qrListener = (qr: string) => {
        if (!qrCodeResolved) {
          //console.log(`✅ Novo QR Code gerado para ${clientId}:`, qr);
          currentClientData.qrCode = qr;
          qrCodeResolved = true;
          clearTimeout(qrCodeTimeout);
          clearTimeout(authTimeout); // Limpa também o timeout de autenticação
          resolve(qr);
        }
      };

      const authListener = async () => {
        if (!authResolved) {
          //console.log(`✨ Cliente ${clientId} AUTENTICADO com sucesso!`);
          currentClientData.authenticated = true;
          currentClientData.qrCode = undefined;
          authResolved = true;
          clearTimeout(qrCodeTimeout); // Limpa o timeout de QR
          clearTimeout(authTimeout);

          try {
            const info: ClientInfo = await currentClientData.client.info;
            if (info && info.wid && info.wid.user) {
              currentClientData.phoneNumber = info.wid.user;
              //console.log(`📞 Número do cliente ${clientId} atualizado: ${currentClientData.phoneNumber}`);
              await this.upsertChannelUser(clientId, currentClientData.phoneNumber);
            }
          } catch (numError: any) {
            console.warn(`⚠️ Não foi possível obter o número do cliente ${clientId} após autenticação:`, numError.message);
          }
          // Resolve a promise aqui também, caso o 'authenticated' venha antes do 'ready'
          resolve(currentClientData.qrCode || null); // Retorna null se QR não estiver disponível (já autenticado)
        }
      };

      const readyListener = async () => {
        if (!authResolved) { // Verifica novamente para evitar duplicidade com 'authenticated'
          //console.log(`🚀 Cliente ${clientId} PRONTO e ONLINE!`);
          currentClientData.authenticated = true;
          currentClientData.qrCode = undefined;
          authResolved = true;
          clearTimeout(qrCodeTimeout); // Limpa o timeout de QR
          clearTimeout(authTimeout);

          try {
            const info: ClientInfo = await currentClientData.client.info;
            if (info && info.wid && info.wid.user) {
              currentClientData.phoneNumber = info.wid.user;
              //console.log(`📞 Número do cliente ${clientId} atualizado no 'ready': ${currentClientData.phoneNumber}`);
              await this.upsertChannelUser(clientId, currentClientData.phoneNumber);
            }
          } catch (numError: any) {
            console.warn(`⚠️ Não foi possível obter o número do cliente ${clientId} no 'ready':`, numError.message);
          }
          resolve(currentClientData.qrCode || null); // Retorna null se QR não estiver disponível (já autenticado)
        }
      };

      const disconnectedListener = async (reason: string) => {
        console.warn(`🔌 Cliente ${clientId} foi DESCONECTADO! Motivo: ${reason}`);
        if (currentClientData) {
          currentClientData.authenticated = false;
          currentClientData.qrCode = undefined;
          //console.log(`🔄 Estado de autenticação para ${clientId} atualizado para false.`);
          await this.removeChannelUser(clientId);
        }
        clearTimeout(qrCodeTimeout);
        clearTimeout(authTimeout);
        resolve(null); // Cliente desconectou, resolve com null pois não há QR válido
      };

      const errorListener = async (error: any) => {
        console.error(`❌ Erro geral para cliente ${clientId}:`, error.message);
        if (currentClientData) {
          currentClientData.authenticated = false;
          currentClientData.qrCode = undefined;
          await this.removeChannelUser(clientId);
        }
        // É importante remover os listeners específicos aqui para evitar múltiplos acionamentos
        currentClientData.client.removeAllListeners('qr');
        currentClientData.client.removeAllListeners('authenticated');
        currentClientData.client.removeAllListeners('ready');
        // Não remove 'disconnected' e 'error' daqui, pois eles são gerenciados pelo startClientMonitoring.
        clearTimeout(qrCodeTimeout);
        clearTimeout(authTimeout);
        resolve(null); // Erro, resolve com null
      };

      // Adiciona os listeners para esta instância específica de geração de QR
      currentClientData.client.once('qr', qrListener);
      currentClientData.client.once('authenticated', authListener);
      currentClientData.client.once('ready', readyListener);
      currentClientData.client.once('disconnected', disconnectedListener); // Usar 'once' para este contexto
      currentClientData.client.once('auth_failure', disconnectedListener); // Capturar falha de auth
      currentClientData.client.once('error', errorListener);

      qrCodeTimeout = setTimeout(() => {
        if (!qrCodeResolved && !authResolved) {
          console.warn(`⏳ Tempo limite para QR Code do cliente ${clientId} esgotado.`);
          // Se não houver QR e nem autenticação após X segundos, resolve com null.
          currentClientData.client.removeAllListeners('qr');
          currentClientData.client.removeAllListeners('authenticated');
          currentClientData.client.removeAllListeners('ready');
          currentClientData.client.removeAllListeners('disconnected');
          currentClientData.client.removeAllListeners('auth_failure');
          currentClientData.client.removeAllListeners('error');
          resolve(null);
        }
      }, 30 * 1000); // 30 segundos para o QR Code

      authTimeout = setTimeout(() => {
        if (!authResolved && !qrCodeResolved) { // Se nem QR nem autenticação
          console.warn(`⏰ Cliente ${clientId} não autenticado em 60 segundos após a inicialização.`);
          // Limpa todos os listeners para evitar vazamentos
          currentClientData.client.removeAllListeners('qr');
          currentClientData.client.removeAllListeners('authenticated');
          currentClientData.client.removeAllListeners('ready');
          currentClientData.client.removeAllListeners('disconnected');
          currentClientData.client.removeAllListeners('auth_failure');
          currentClientData.client.removeAllListeners('error');
          // Tenta destruir o cliente se ele ainda estiver ativo e não autenticado
          if (currentClientData.client.pupBrowser && currentClientData.client.pupBrowser.isConnected()) {
              //console.log(`🔌 Destruindo cliente ${clientId} após timeout de autenticação.`);
              currentClientData.client.destroy().catch(e => console.warn(`Erro ao destruir cliente no timeout: ${e.message}`));
          }
          currentClientData.authenticated = false;
          currentClientData.qrCode = undefined;
          this.removeChannelUser(clientId).catch(e => console.error(`Erro ao remover usuário do canal após timeout: ${e.message}`));
          resolve(null); // Resolve com null indicando que não houve sucesso
        }
      }, 60 * 1000); // 60 segundos para autenticação (inclui o tempo do QR)

      //console.log(`🔄 Cliente ${clientId} não autenticado. Inicializando para obter QR Code...`);
      try {
        currentClientData.client.initialize();
      } catch (error: any) {
        console.error(`❌ Falha ao inicializar cliente ${clientId}:`, error.message);
        clearTimeout(qrCodeTimeout);
        clearTimeout(authTimeout);
        resolve(null); // Erro na inicialização, resolve com null
      }
    });
  }

  async checkAuthentication(clientId: string): Promise<boolean> {
        if (!clientId || clientId === undefined) return false;

    const clientData = this.clients.get(clientId);
    if (!clientData) {
      console.warn(`⚠️ Cliente ${clientId} não encontrado no Map durante a verificação de autenticação.`);
      return false;
    }

    try {
      const client = clientData.client;
      // Verifica se o navegador Puppeteer está conectado
      if (client.pupBrowser && !client.pupBrowser.isConnected()) {
        //console.log(`🔌 Cliente ${clientId}: Navegador Puppeteer desconectado.`);
        if (clientData.authenticated) { // Se estava autenticado, mas o navegador caiu
          clientData.authenticated = false;
          clientData.qrCode = undefined;
          //console.log(`🔄 Cliente ${clientId} foi marcado como NÃO autenticado (navegador desconectado).`);
          await this.removeChannelUser(clientId);
        }
        return false;
      }

      // Se o navegador está conectado, tenta obter o estado do cliente
      const state = await client.getState();
      const isAuthenticated = state === 'CONNECTED';
      //console.log(`🔍 Status de autenticação para ${clientId}: ${isAuthenticated ? 'Conectado' : 'Desconectado'} (Estado wweb.js: ${state})`);

      // Atualiza o estado no Map se houver divergência
      if (clientData.authenticated !== isAuthenticated) {
        clientData.authenticated = isAuthenticated;
        clientData.qrCode = isAuthenticated ? undefined : clientData.qrCode;
        //console.log(`🔄 Estado de autenticação para ${clientId} atualizado para ${isAuthenticated}.`);

        if (!isAuthenticated) {
          await this.removeChannelUser(clientId);
        }
      }

      // Tenta obter o número de telefone se autenticado e ainda não tiver
      if (isAuthenticated && !clientData.phoneNumber) {
        try {
          const info: ClientInfo = await client.info;
          if (info && info.wid && info.wid.user) {
            clientData.phoneNumber = info.wid.user;
            //console.log(`📞 Número do cliente ${clientId} obtido: ${clientData.phoneNumber}`);
            await this.upsertChannelUser(clientId, clientData.phoneNumber);
          }
        } catch (numError: any) {
          console.warn(`⚠️ Não foi possível obter o número do cliente ${clientId}:`, numError.message);
        }
      } else if (isAuthenticated && clientData.phoneNumber) {
        // Se autenticado e já tem o número, apenas garante que está no DB
        await this.upsertChannelUser(clientId, clientData.phoneNumber);
      }

      return isAuthenticated;

    } catch (error: any) {
      console.error(`❌ Erro ao verificar autenticação para cliente ${clientId}:`, error.message);
      if (clientData.authenticated) { // Se estava autenticado, mas a verificação falhou
        clientData.authenticated = false;
        clientData.qrCode = undefined;
        //console.log(`🔄 Cliente ${clientId} marcado como NÃO autenticado devido a erro na verificação.`);
        await this.removeChannelUser(clientId);
      }
      return false;
    }
  }

  getAuthenticatedNumber(clientId: string): string | null {
        if (!clientId || clientId === undefined) return null;
    return this.clients.get(clientId)?.phoneNumber || null;
  }

  async findSingleWhatsAppUser(clientId: string): Promise<ChannelUsers | null> {
        if (!clientId || clientId === undefined) return null;
    try {
      const user = await this.channelUsersRepository.findOne({ where: { channelType: 'whatsapp', clientId: clientId} });
      //console.log(`🔍 Usuário WhatsApp encontrado:`, user);
      return user || null;
    } catch (error: any) {
      console.error(`❌ Erro ao buscar o usuário do canal WhatsApp:`, error.message);
     // throw new Error(`Erro ao buscar usuário do canal WhatsApp.`);
     return null;
    }
  }

  async getClientData(clientId: string) {
       if (!clientId || clientId === undefined) return null;
    const clientData = this.clients.get(clientId);
    if (!clientData) return null; // Simplificado

    return {
      authenticated: clientData.authenticated,
      phoneNumber: clientData.phoneNumber,
      qrCode: clientData.qrCode,
      createdAt: clientData.createdAt,
    };
  }

  private async monitorClients(): Promise<void> {
    //console.log(`\n--- Executando rotina de monitoramento de clientes --- ${new Date().toISOString()}`);
    for (const [clientId] of Array.from(this.clients.entries())) { // Iterar apenas sobre os IDs
      //console.log(`Processando cliente: ${clientId}`);
      // checkAuthentication já lida com a atualização do Map e do DB
      await this.checkAuthentication(clientId);
    }
    //console.log(`--- Fim da rotina de monitoramento de clientes ---\n`);
  }

  public startClientMonitoring(): void {
    if (this.monitoringInterval) {
      //console.log('Monitoramento de clientes já está ativo.');
      return;
    }
    //console.log('Iniciando monitoramento contínuo de clientes a cada 30 segundos.');

    // Adiciona ou re-adiciona listeners para clientes já existentes no Map
    // Isso garante que cada instância de cliente tenha os listeners globais de monitoramento.
    for (const clientId of this.clients.keys()) {
      const clientData = this.clients.get(clientId);
      if (clientData) {
        // Remove todos os listeners existentes para evitar duplicações
        clientData.client.removeAllListeners('disconnected');
        clientData.client.removeAllListeners('error');
        clientData.client.removeAllListeners('auth_failure'); // Adicionado para cobrir falhas de autenticação no monitor

        // Adiciona os listeners de volta
        clientData.client.on('disconnected', async (reason) => {
          console.warn(`🔌 [MONITOR] Cliente ${clientId} foi DESCONECTADO! Motivo: ${reason}`);
          if (clientData) {
            clientData.authenticated = false;
            clientData.qrCode = undefined;
            //console.log(`🔄 [MONITOR] Estado de autenticação para ${clientId} atualizado para false.`);
            await this.removeChannelUser(clientId);
          }
        });
        clientData.client.on('auth_failure', async (reason) => { // Novo listener para o monitor
          console.error(`❌ [MONITOR] Cliente ${clientId} falha de autenticação! Motivo: ${reason}`);
          if (clientData) {
            clientData.authenticated = false;
            clientData.qrCode = undefined;
            await this.removeChannelUser(clientId);
          }
        });
        clientData.client.on('error', async (error) => {
          console.error(`❌ [MONITOR] Erro geral para cliente ${clientId}:`, error.message);
          if (clientData) {
            clientData.authenticated = false;
            clientData.qrCode = undefined;
            await this.removeChannelUser(clientId);
          }
        });
      }
    }

    this.monitoringInterval = setInterval(() => {
      this.monitorClients();
    }, 30 * 1000);
  }

  public stopClientMonitoring(): void {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
      //console.log('Monitoramento de clientes parado.');
    }
  }

  private async upsertChannelUser(clientId: string, whatsappNumber: string): Promise<void> {
       if (!clientId || clientId === undefined) return;

          if (!whatsappNumber || whatsappNumber === undefined) return;
    try {
      let channelUser = await this.channelUsersRepository.findOne({
        where: { clientId: clientId, channelType: 'whatsapp' },
      });

      if (channelUser) {
        if (channelUser.whatsappNumber !== whatsappNumber) {
          channelUser.whatsappNumber = whatsappNumber;
          await this.channelUsersRepository.save(channelUser);
          //console.log(`📊 Usuário de canal WhatsApp atualizado no DB para ${clientId}: ${whatsappNumber}`);
        } else {
          //console.log(`📊 Usuário de canal WhatsApp para ${clientId} já atualizado no DB. Nenhuma mudança.`);
        }
      } else {
        channelUser = this.channelUsersRepository.create({
          clientId: clientId,
          channelType: 'whatsapp',
          whatsappNumber: whatsappNumber,
        });
        await this.channelUsersRepository.save(channelUser);
        //console.log(`✨ Novo usuário de canal WhatsApp criado no DB para ${clientId}: ${whatsappNumber}`);
      }
    } catch (error: any) {
      console.error(`❌ Erro ao atualizar/criar usuário de canal WhatsApp no DB para ${clientId}:`, error.message);
    }
  }

  private async removeChannelUser(clientId: string): Promise<boolean> {
         if (!clientId || clientId === undefined) return false;
    try {
      const result = await this.channelUsersRepository.delete({
        clientId: clientId,
        channelType: 'whatsapp',
      });
      if (result.affected && result.affected > 0) {
        //console.log(`🗑 Usuário de canal WhatsApp removido do DB para ${clientId}.`);
        return true;
      } else {
        return false;
        //console.log(`⚠️ Usuário de canal WhatsApp para ${clientId} não encontrado no DB para remoção.`);
      }
    } catch (error: any) {
      return false;
      console.error(`❌ Erro ao remover usuário de canal WhatsApp do DB para ${clientId}:`, error.message);
    }
  }

private async initializeClientsFromAuthPath(): Promise<void> {
  //console.log('🚀 Iniciando rotina de reautenticação de clientes existentes...');

  // Usa a propriedade validada authPathBase
  if (!fs.existsSync(this.authPathBase)) {
    //console.log(`⚠️ Diretório de autenticação não encontrado: ${this.authPathBase}. Nenhuma sessão para carregar.`);
    return;
  }

  // --- Adição para excluir session_undefined ---
  const undefinedSessionPath = path.join(this.authPathBase, 'session-undefined');
  if (fs.existsSync(undefinedSessionPath)) {
    console.warn(`🗑️ Encontrado diretório de sessão 'session-undefined'. Excluindo-o.`);
    try {
      await fs.promises.rm(undefinedSessionPath, { recursive: true, force: true });
      //console.log(`✅ Diretório 'session-undefined' excluído com sucesso.`);
    } catch (error: any) {
      console.error(`❌ Erro ao excluir o diretório 'session-undefined':`, error.message);
    }
  }
  // --- Fim da adição ---

  const sessionDirs = fs.readdirSync(this.authPathBase, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory() && dirent.name.startsWith('session-'))
    .map(dirent => dirent.name.replace('session-', '')); // Extrai apenas o clientId

  if (sessionDirs.length === 0) {
    //console.log('✅ Nenhum cliente salvo encontrado no diretório de autenticação.');
    return;
  }

  //console.log(`⏳ Encontrados ${sessionDirs.length} clientes salvos. Tentando reautenticar...`);

  for (const clientId of sessionDirs) {
    //console.log(`\n--- Processando cliente salvo: ${clientId} ---`);
    let connected = false;
    for (let attempt = 1; attempt <= this.MAX_RECONNECTION_ATTEMPTS; attempt++) {
      //console.log(`🔁 Tentativa ${attempt}/${this.MAX_RECONNECTION_ATTEMPTS} de reconexão para cliente ${clientId}...`);

      // Garante que o cliente é uma nova instância limpa para a tentativa
      if (this.clients.has(clientId)) {
        const clientData = this.clients.get(clientId);
        try {
          if (clientData?.client.pupBrowser && clientData.client.pupBrowser.isConnected()) {
            //console.log(`🔌 Cliente ${clientId}: Navegador ainda conectado. Destruindo antes de tentar reconectar.`);
            await clientData.client.destroy();
          } else {
            //console.log(`ℹ️ Cliente ${clientId}: Instância existente mas navegador não conectado. Removendo do Map.`);
          }
          this.clients.delete(clientId); // Remove do Map para recriar
        } catch (destroyError: any) {
          console.warn(`⚠️ Erro ao tentar destruir instância existente para ${clientId} antes de recriar:`, destroyError.message);
        }
      }

      const client = await this.createClientInstance(clientId);
      if (!client) {
        console.error(`❌ Falha ao criar instância para ${clientId}. Pulando esta tentativa.`);
        continue; // Pula para a próxima tentativa
      }

      const clientData = this.clients.get(clientId); // Pega a ClientData recém-criada
      if (!clientData) {
        console.error(`❌ ClientData não encontrada para ${clientId} após criação. Isso não deveria acontecer.`);
        continue;
      }

      try {
        // Usa uma Promise para esperar o resultado da conexão com timeout
        await new Promise<void>((resolve) => {
          const connectTimeout = setTimeout(() => {
            console.warn(`⏰ Tempo limite de conexão excedido para ${clientId} na tentativa ${attempt}.`);
            resolve(); // Resolve para que a lógica de tentativas continue
          }, 60 * 1000); // 60 segundos de tempo limite para cada tentativa

          // Listeners para a instância de reconexão
          client.once('ready', async () => {
            //console.log(`✅ Cliente ${clientId} PRONTO e ONLINE na tentativa ${attempt}!`);
            clientData.authenticated = true;
            clientData.qrCode = undefined;
            clearTimeout(connectTimeout); // Limpa o timeout
            try {
              const info: ClientInfo = await client.info;
              if (info && info.wid && info.wid.user) {
                clientData.phoneNumber = info.wid.user;
                //console.log(`📞 Número do cliente ${clientId} obtido: ${clientData.phoneNumber}`);
                await this.upsertChannelUser(clientId, clientData.phoneNumber);
              }
            } catch (numError: any) {
              console.warn(`⚠️ Não foi possível obter o número do cliente ${clientId} após reconexão:`, numError.message);
            }
            connected = true; // Marca como conectado
            resolve(); // Resolve a promise
          });

          client.once('authenticated', async () => {
            //console.log(`✨ Cliente ${clientId} AUTENTICADO com sucesso na tentativa ${attempt}! (Antes de Ready)`);
            // O estado de autenticação será definido por 'ready' ou 'checkAuthentication'
          });

          client.once('disconnected', async (reason) => {
            console.warn(`🔌 Cliente ${clientId} DESCONECTADO durante a tentativa ${attempt}! Motivo: ${reason}`);
            clientData.authenticated = false;
            clientData.qrCode = undefined;
            await this.removeChannelUser(clientId); // Remove do DB se desconectou
            clearTimeout(connectTimeout);
            resolve(); // Resolve a promise para que a próxima tentativa possa ocorrer
          });

          client.once('auth_failure', async (reason) => {
            console.error(`❌ Cliente ${clientId} falha de autenticação na tentativa ${attempt}! Motivo: ${reason}`);
            clientData.authenticated = false;
            clientData.qrCode = undefined;
            await this.removeChannelUser(clientId); // Remove do DB se falhou
            clearTimeout(connectTimeout);
            resolve(); // Resolve a promise para que a próxima tentativa possa ocorrer
          });

          client.once('error', async (error) => {
            console.error(`❌ Erro durante a inicialização/reconexão para ${clientId} na tentativa ${attempt}:`, error.message);
            clientData.authenticated = false;
            clientData.qrCode = undefined;
            await this.removeChannelUser(clientId);
            clearTimeout(connectTimeout);
            resolve(); // Resolve a promise para que a próxima tentativa possa ocorrer
          });

          //console.log(`⚡ Inicializando cliente ${clientId} para reconexão...`);
          client.initialize();
        });

        if (connected) {
          //console.log(`✅ Cliente ${clientId} reconectado com sucesso após ${attempt} tentativas.`);
          break; // Sai do loop de tentativas, pois conectou
        }

      } catch (error: any) {
        console.error(`❌ Erro inesperado ao tentar reconectar ${clientId}:`, error.message);
      }
    }

    if (!connected) {
      console.warn(`⚠️ Cliente ${clientId} não conseguiu reconectar após ${this.MAX_RECONNECTION_ATTEMPTS} tentativas.`);
      //console.log(`🗑 Removendo dados e diretório de sessão para ${clientId} devido a falha na reconexão.`);
      // Limpar dados do cliente que não reconectou
      await this.removeClientInstance(clientId);
    }
    //console.log(`--- Fim do processamento para cliente ${clientId} ---\n`);
  }
  //console.log('✅ Rotina de reautenticação de clientes concluída.');
}

    async isValidNumber(clientId: string, whatsappNumber: string): Promise<boolean | { error: string }> {
      if (!clientId || clientId === undefined) return { error: "clientId não informado." };
      if (!whatsappNumber || whatsappNumber === undefined) return { error: "whatsappNumber não informado." };
        try {
            if (!clientId || !whatsappNumber) {
                console.warn("Parâmetros inválidos: clientId ou whatsappNumber estão vazios.");
                return { error: "Parâmetros inválidos. Necessário clientId e whatsappNumber." };
            }

            const client = await this.getClientData(clientId);
            if (!client) {
                console.warn(`Cliente ${clientId} não encontrado ou não autenticado.`);
                return { error: "Cliente não autenticado ou não encontrado." };
            }

            const formattedNumber = whatsappNumber.replace(/\D/g, "");
            if (formattedNumber.length < 10) {
                console.warn(`Número inválido: ${whatsappNumber}`);
                return { error: "Número de telefone inválido." };
            }

            const chatId = `${formattedNumber}@c.us`;
            const clientMap = this.clients.get(clientId);
            if (clientMap && clientMap.authenticated) {
              let isRegistered = clientMap.client.isRegisteredUser(chatId);
              //console.log(`Número ${whatsappNumber} (${chatId}) é válido? ${isRegistered}`);
              return isRegistered;
            }

            //console.log(`Número ${whatsappNumber} (${chatId}) é válido? false`);
            return false;
        } catch (error: any) {
            console.error(`Erro ao verificar número ${whatsappNumber} para cliente ${clientId}:`, error);
            return { error: error.message };
        }
    }


        async sendMessage(clientId: string, phone: string, message: string): Promise<string | {error: string}> {
                if (!clientId || clientId === undefined) return { error: "clientId não informado." };
      if (!phone || phone === undefined) return { error: "phone não informado." };
       if (!message || message === undefined) return { error: "message não informada." };

        const client = this.clients.get(clientId)?.client;
        if (!client || !(await this.checkAuthentication(clientId))) throw new Error('Usuário não autenticado ou cliente não encontrado.');

        if (!phone.match(/^\d+$/)) throw new Error(`Número inválido: ${phone}`);

        await client.sendMessage(`${phone}@c.us`, message);
        return 'Mensagem enviada!';
    }

    async sendBulkMessage(clientId: string, phones: string[], message: string) {
                      if (!clientId || clientId === undefined) return { success: false, results: [] };
      if (!Array.isArray(phones) || phones.length === 0) return { success: false, results: []};
       if (!message || message === undefined) return { success: false, results: [] };

        const client = this.clients.get(clientId)?.client;
        if (!client || !(await this.checkAuthentication(clientId))) throw new Error('Usuário não autenticado ou cliente não encontrado.');

        const results: { phone: string; status: string }[] = [];
        for (const phone of phones) {
            try {
                await client.sendMessage(`${phone}@c.us`, message);
                results.push({ phone, status: 'Enviado' });
                await new Promise(resolve => setTimeout(resolve, 1000)); // Pequeno delay
            } catch (error: any) {
                results.push({ phone, status: `Erro: ${error.message}` });
            }
        }
        return { success: true, results };
    }

    async sendBulkCustomMessage(clientId: string, messages: { phone: string, message: string }[]) {
                            if (!clientId || clientId === undefined) return { success: false, results: [] };
      if (!Array.isArray(messages) || messages.length === 0) return { success: false, results: []};

        const client = this.clients.get(clientId)?.client;
        if (!client || !(await this.checkAuthentication(clientId))) throw new Error('Usuário não autenticado ou cliente não encontrado.');

        const results: { phone: string; status: string }[] = [];
        for (const { phone, message } of messages) {
            try {
                await client.sendMessage(`${phone}@c.us`, message);
                results.push({ phone, status: 'Enviado' });
                await new Promise(resolve => setTimeout(resolve, 1000)); // Pequeno delay
            } catch (error: any) {
                results.push({ phone, status: `Erro: ${error.message}` });
            }
        }
        return { success: true, results };
    }

    async sendMessageCheck(clientId: string, phoneNumber: string, message = 'Teste de verificação'): Promise<boolean> {
      
                      if (!clientId || clientId === undefined) return false;
      if (!phoneNumber || phoneNumber === undefined) return false;
       if (!message || message === undefined) return false;   
      
      try {
            const client = this.clients.get(clientId)?.client;
            if (!client || !(await this.checkAuthentication(clientId))) {
                console.warn(`Cliente ${clientId} não está autenticado.`);
                return false;
            }

            const chatId = `${phoneNumber.replace(/\D/g, '')}@c.us`;
            await client.sendMessage(chatId, message);
            return true;
        } catch (error) {
            console.error(`Erro ao enviar mensagem de checagem para ${phoneNumber} no cliente ${clientId}:`, error);
            return false;
        }
    }
}