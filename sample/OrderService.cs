namespace Sample;

public record Order(int Id, decimal Amount, bool Paid);

public interface IOrderRepository
{
    Order? Find(int id);
    IReadOnlyList<Order> All();
}

public class OrderService(IOrderRepository repository)
{
    public decimal OutstandingTotal()
    {
        return repository.All().Where(o => !o.Paid).Sum(o => o.Amount);
    }

    public bool IsPaid(int id)
    {
        throw new NotImplementedException();
    }
}
