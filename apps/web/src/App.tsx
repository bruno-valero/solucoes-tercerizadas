import { useQuery } from "@tanstack/react-query";

type Saude = { ok: boolean; banco: boolean };

async function buscarSaude(): Promise<Saude> {
  const resposta = await fetch("/api/saude");
  // A API devolve o corpo mesmo em 503 (banco fora), então não lançamos por status.
  return (await resposta.json()) as Saude;
}

export function App() {
  const { data, error, isPending } = useQuery({
    queryKey: ["saude"],
    queryFn: buscarSaude,
    refetchInterval: 5_000,
  });

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", margin: "2rem" }}>
      <h1>RotaCerta Sync</h1>
      <h2>Saúde da API</h2>
      {isPending && <p>Consultando...</p>}
      {error && <p>API inacessível: {error.message}</p>}
      {data && <pre data-testid="saude">{JSON.stringify(data, null, 2)}</pre>}
      <p>Atualiza a cada 5 s.</p>
    </main>
  );
}
