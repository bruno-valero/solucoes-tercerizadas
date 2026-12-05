# Manual do candidato

> Transcrição fiel do PDF `RotaCerta _ Portal do Embarcador.pdf` (origem: `https://rotacerta.solucoesterceirizadas.com.br/desafio`).

Desafio técnico · Desenvolvedor(a) Full Stack · Soluções Terceirizadas
**Integração com o portal da RotaCerta Logística**

Este manual explica **como conduzir o desafio, do primeiro acesso à demonstração ao vivo**. O enunciado diz o que construir. Aqui você encontra o passo a passo, o que será avaliado e como se preparar.

## 1. O desafio e o que guardar

Construir uma **aplicação local** que se conecta ao portal da RotaCerta, guarda as entregas da sua empresa numa base própria e as mostra numa interface web, **mantendo tudo atualizado**. Depois do prazo, você demonstra ao vivo que ela funciona e conversa sobre como a construiu.

O portal **não tem API pública nem documentação**. Descobrir como ele funciona faz parte do desafio.

### O que a sua aplicação precisa guardar

Para **cada entrega da sua empresa**, guarde na sua base:

| Informação | O que é |
|---|---|
| **Código de rastreio** | Identifica a entrega (ex.: `RC4K9P2M7XBR`). É a chave para não duplicar. |
| **Nota fiscal e pedido** | Os números da nota fiscal e do pedido do cliente |
| **Destinatário** | Nome, cidade e UF |
| **Origem** | A unidade da RotaCerta que despachou (cidade e UF) |
| **Carga** | Peso, volumes, valor da mercadoria e valor do frete |
| **Situação** | Status atual, previsão de entrega e, se já foi entregue, a data da entrega |
| **Datas do portal** | Quando a entrega foi registrada e quando foi atualizada pela última vez, como o portal informa |
| **Histórico de ocorrências** | Cada ocorrência da entrega, com tipo, descrição, local e data e hora |

Regras importantes:

- Guarde **todas as entregas** da sua empresa: as que já existiam quando você começou, as que forem surgindo depois e também as já finalizadas (entregues, devolvidas e canceladas).
- Cada entrega deve aparecer **uma vez só** na base, **no estado mais recente** que o portal informa.
- O **histórico de ocorrências** deve estar **completo**, do registro até a última ocorrência.
- Guarde o status **como o portal informa**. Na interface, você pode exibi-lo de forma mais amigável.
- Guarde **só o que é da sua empresa** e o que o portal mostra para cada entrega. Não é preciso guardar sessões, logs nem os indicadores do painel (pontualidade, mapa, gráficos): eles se calculam a partir das entregas.
- O portal pode evoluir. Se passarem a aparecer informações novas, a sua aplicação **não deve quebrar**.

### O que a interface deve mostrar

No mínimo:

- uma **lista das entregas**, com filtro por status e paginação (busca por código, nota fiscal ou destinatário é um bônus);
- o **detalhe de uma entrega**, com as informações acima e o histórico de ocorrências.

Os dados da sua interface devem ser **iguais aos do portal**. Se uma entrega muda no portal, ela precisa mudar na sua aplicação em tempo próximo ao real.

## 2. Prazos

| Quando | O que acontece |
|---|---|
| **Ao receber seu login e senha** | Você já pode começar: entre no portal e responda o questionário de perfil (cerca de 15 minutos) |
| **Até o fim do seu acesso** | Você desenvolve a sua solução. A data e o horário estão na mensagem que você recebeu e no topo do portal ("Acesso até …") |
| **Prazo de entrega** | Você envia o link do repositório. O prazo aparece na página de envio e termina cerca de 4 horas depois do fim do acesso |
| **Depois do prazo** | Demonstração ao vivo e conversa sobre o código (cerca de 35 minutos, em horário combinado individualmente) |

Todos os horários são de Brasília. Seu acesso funciona desde o momento em que você recebe o login e a senha.

## 3. Como conduzir o trabalho

### Passo 1: conheça o portal como um usuário

Entre com o login e a senha recebidos. Explore todas as telas: painel, lista de entregas, filtros, detalhe de uma entrega. Perceba o que o portal mostra e **o que muda com o tempo**. Novas entregas aparecem e as existentes avançam de status.

### Passo 2: descubra como ele funciona por baixo

O portal é uma aplicação web comum, e o que ele mostra vem de algum lugar. Use as **ferramentas de desenvolvedor do navegador** para observar o que acontece quando você navega, filtra e pagina. Algumas perguntas que ajudam:

- Como o portal sabe quem você é? O que acontece quando a sessão expira?
- De onde vêm os dados exibidos? Como ele separa em páginas?
- Que filtros existem? Algum deles ajuda a buscar **só o que mudou**?
- O que acontece quando você faz muitas requisições seguidas?

Anote o que descobrir. Isso vai para o seu README.

### Passo 3: planeje antes de codar

Decida como a sua solução vai:

- se autenticar e **manter** a sessão;
- fazer a **primeira carga** de todas as entregas;
- depois **se manter atualizada** sem baixar tudo de novo a cada vez;
- **evitar duplicidade** na sua base;
- guardar o **histórico de ocorrências** de cada entrega;
- se comportar quando o portal **falhar, ficar lento ou ficar fora do ar**.

### Passo 4: construa

Monte as três partes: o **coletor** (integra com o portal), a **base de dados** e a **interface web** para consulta. Não precisa ser bonita, e sim útil e correta. Pode usar a linguagem, as bibliotecas e as ferramentas que preferir.

### Passo 5: teste com dados reais

Como o portal está sempre gerando e atualizando entregas, você pode conferir por conta própria se a sua aplicação acompanha as mudanças. Compare o que ela mostra com o que o portal mostra.

### Passo 6: prepare a entrega e a demonstração

Veja as seções 5 e 6.

## 4. Convivência com o portal

Trate o portal como trataria um sistema real de um parceiro:

- **Ele pode limitar requisições, ficar instável, lento ou indisponível.** Sua solução deve lidar com isso sem quebrar nem perder dados.
- **Seja um bom cliente.** Evite pedir mais do que precisa. Se o portal pedir para esperar, espere.
- **Não tente explorar vulnerabilidades.** O objetivo é integrar, não invadir.
- **Não compartilhe seu acesso.** Os dados de cada candidato são diferentes e o seu login é pessoal.

Observamos o comportamento da sua aplicação no portal durante a semana. Isso faz parte da avaliação.

## 5. O que entregar

Até o **prazo de entrega** (informado na página de envio), envie o **link do repositório Git**: entre no portal e clique em **Enviar repositório** no menu. Não precisa de senha extra. Depois do fim do acesso, o seu login continua funcionando até o prazo de entrega, só para isso (os dados das entregas fecham).

Você pode enviar mais de uma vez, e vale o último envio. Se o repositório for privado, dê acesso de leitura ao usuário que informaremos.

### O que o repositório precisa ter

1. **O código** da aplicação (coletor, base e interface).
2. **Instruções para executar do zero**, de preferência com Docker Compose. O ideal é que alguém consiga subir tudo com poucos comandos.
3. **Um README** com:
   - a arquitetura e as decisões técnicas, e por que você as tomou;
   - **como você descobriu o funcionamento do portal**;
   - como a solução lida com sessão, limite de requisições, falhas, duplicidade e atualização;
   - o que ficou de fora e o que você faria com mais tempo.
4. **Nenhuma senha ou credencial no código.** Use variáveis de ambiente e um arquivo de exemplo.

## 6. A demonstração ao vivo

É uma conversa online de cerca de 35 minutos, em duas partes.

### Parte 1: demonstração com o portal real (cerca de 20 min)

Você compartilha a tela e:

1. **sobe a sua aplicação do zero**, com a base vazia, seguindo o seu README;
2. mostra a **carga inicial** das entregas;
3. mostra que ela **continua sincronizada** enquanto a equipe provoca situações no portal ao vivo. **Não vamos dizer quais.**

Você **não precisa deixar nada rodando durante a semana**. O importante é que funcione de verdade quando for ligado.

### Parte 2: conversa sobre o que você construiu (cerca de 15 min)

Você explica, **com as suas palavras**, como a solução funciona e o que acontece quando algo dá errado. Também vamos conversar sobre **como você usou a IA**: o que pediu, o que precisou corrigir e como percebeu que algo estava errado. Não precisa saber cada linha do código nem conhecer os detalhes técnicos: o importante é entender o que está acontecendo e saber dizer como você resolveu.

### Checklist antes da demonstração

- [ ] A aplicação sobe do zero com os comandos do README, **testado em uma base vazia**.
- [ ] A interface mostra as entregas e é fácil de mostrar na tela.
- [ ] Os logs do seu coletor estão visíveis (terminal ou tela). Isso ajuda a mostrar o que ele está fazendo.
- [ ] Você consegue explicar, em poucas palavras, o que o seu sistema faz quando o portal falha, demora ou desconecta.
- [ ] Internet estável, câmera e microfone funcionando, e um ambiente em que você consegue compartilhar a tela e um terminal ao mesmo tempo.
- [ ] Credenciais fora do código, em variáveis de ambiente.

## 7. O que será avaliado

**Soluções parciais bem documentadas também contam.** Priorize o essencial e explique suas escolhas.

Estamos avaliando principalmente **como você investiga, raciocina e encontra soluções**, e se você entende o que está acontecendo no que construiu. Não é preciso dominar os detalhes técnicos nem conhecer a nossa stack (Python/FastAPI, React/TypeScript e PostgreSQL). Use a que preferir.

## 8. Uso de IA

**Pode e deve usar ferramentas de IA.** No trabalho usamos muita IA, então o que avaliamos é como você a **conduz**: entender o que ela fez, perceber quando ela erra, testar o resultado e saber explicá-lo com as suas palavras. Não é preciso dominar cada detalhe técnico, mas é preciso saber o que está acontecendo.

## 9. Perguntas frequentes

**Preciso hospedar a aplicação em algum servidor?** Não. Ela roda na sua máquina.

**Preciso deixar a aplicação rodando durante a semana?** Não. Só precisa funcionar quando for ligada, principalmente na demonstração.

**Posso usar qualquer linguagem ou banco de dados?** Sim. A única exigência é conseguir subir do zero com as instruções do README.

**Posso trabalhar em dupla?** Não. O desafio é individual e será defendido por você.

**O portal ficou fora do ar. O que faço?** É parte do desafio: a sua aplicação deve lidar com isso. Se achar que algo está realmente errado, escreva para o contato do processo seletivo.

**Posso tirar dúvidas?** Dúvidas sobre o enunciado e a entrega, por e-mail ao contato do processo seletivo. **Não respondemos dúvidas sobre o funcionamento interno do portal**, porque descobrir isso é o desafio.

**Não consegui fazer tudo. Vale enviar?** Sim. Envie o que tiver, com um README que explique o que funciona, o que não funciona e o que você faria a seguir.

**Esqueci a senha ou meu acesso não funciona.** Fale com o contato do processo seletivo. Seu acesso funciona desde que você recebe o login e a senha e vai até o prazo que aparece no topo do portal. Se aparecer "estamos preparando o seu ambiente", espere alguns segundos: a página atualiza sozinha.

Boa sorte! Estamos curiosos para ver como você resolve.
